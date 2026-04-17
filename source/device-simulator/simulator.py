#!/usr/bin/env python3
"""
FDM 3D Printer Simulator for Smart Products Demo
Simulates FDM 3D Printers with 4 operational scenarios
"""

import argparse
import json
import time
import random
import sys
import os
import threading
from datetime import datetime, timezone
from awscrt import io, mqtt
from awsiot import mqtt_connection_builder
import boto3
from botocore.exceptions import BotoCoreError, ClientError, NoCredentialsError


def get_aws_region():
    """
    Get AWS region with smart fallback:
    1. Check AWS_REGION environment variable
    2. Check AWS_DEFAULT_REGION environment variable
    3. If neither set, prompt user interactively
    """
    region = os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION")

    if region:
        # Region is set - use it silently
        print(f"Using AWS region: {region}")
        return region

    # Region not set - prompt user
    return prompt_for_region()


def prompt_for_region():
    """Interactively prompt user for AWS region (only when not set)."""
    print("\n⚠ AWS_REGION environment variable not set")
    while True:
        region = input("Enter AWS region (or press Enter for us-west-2): ").strip()
        if not region:
            region = "us-west-2"
        if region.count("-") >= 2:  # Basic validation
            print(f"✓ Using region: {region}")
            return region
        print("❌ Invalid region format. Example: us-west-2")


def validate_aws_credentials(region):
    """
    Validate AWS credentials by attempting to list IoT things.

    Args:
        region: AWS region name

    Returns:
        True if credentials are valid, False otherwise
    """
    try:
        iot_client = boto3.client("iot", region_name=region)
        # Minimal query to verify credentials
        iot_client.list_things(maxResults=1)
        print("✓ AWS credentials are valid")
        return True
    except NoCredentialsError:
        print("\n❌ AWS credentials not found!")
        print("Please configure AWS credentials using one of these methods:")
        print("  1. Run: aws configure")
        print(
            "  2. Set environment variables: AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY"
        )
        print("  3. Use IAM role (if running on EC2/ECS)")
        print("  4. Configure AWS profile: export AWS_PROFILE=your-profile")
        return False
    except ClientError as e:
        error_code = e.response.get("Error", {}).get("Code", "Unknown")
        if error_code == "UnauthorizedException":
            print("\n❌ AWS credentials are invalid or expired!")
        else:
            print(f"\n❌ AWS credentials error: {e}")
        print("Please check your AWS credentials configuration.")
        return False
    except Exception as e:
        print(f"\n❌ Error validating AWS credentials: {e}")
        return False


def get_iot_endpoint(region):
    """
    Automatically query IoT endpoint from AWS IoT Core.

    Args:
        region: AWS region name

    Returns:
        IoT endpoint address or None if query fails
    """
    try:
        iot_client = boto3.client("iot", region_name=region)
        response = iot_client.describe_endpoint(endpointType="iot:Data-ATS")
        endpoint = response["endpointAddress"]
        print(f"✓ Auto-discovered IoT endpoint: {endpoint}")
        return endpoint
    except NoCredentialsError:
        print("⚠ AWS credentials not configured. Cannot auto-discover IoT endpoint.")
        return None
    except ClientError as e:
        print(f"⚠ AWS API error: {e}")
        return None
    except Exception as e:
        print(f"⚠ Error querying IoT endpoint: {e}")
        return None


class DiagnosticsThread(threading.Thread):
    """Dedicated thread for diagnostics generation and publishing"""

    def __init__(self, simulator, device_id):
        super().__init__(daemon=True)
        self.simulator = simulator
        self.device_id = device_id
        self.stop_event = threading.Event()
        self.max_duration = 300  # 5 minutes
        self.interval = 0.5  # 5 seconds

    def run(self):
        """Thread main loop - generates and publishes diagnostics via main connection"""
        start_time = time.time()
        iteration = 0

        print(f"\n{'='*60}")
        print(f"[Diagnostics] Thread started")
        print(f"[Diagnostics] Max duration: {self.max_duration} seconds")
        print(f"[Diagnostics] Publishing interval: {self.interval} seconds")
        print(f"{'='*60}\n")

        try:
            while not self.stop_event.is_set():
                # Check for timeout
                elapsed = time.time() - start_time
                if elapsed >= self.max_duration:
                    print(f"[Diagnostics] Auto-stopping after {self.max_duration}s")
                    break

                # Generate and publish diagnostics via main simulator connection
                diagnostics = self.simulator.generate_diagnostics()
                if self.simulator.publish_diagnostics(diagnostics):
                    iteration += 1
                    remaining = self.max_duration - elapsed
                    print(
                        f"[Diagnostics] #{iteration} published | "
                        f"MCU Temp: {diagnostics['mcu_core_temp_celsius']:.1f}°C | "
                        f"CPU: {diagnostics['mcu_cpu_usage_percent']:.1f}% | "
                        f"Errors: {diagnostics['error_log_entries_count']} | "
                        f"Remaining: {remaining:.0f}s"
                    )

                # Wait for next interval or stop signal
                self.stop_event.wait(self.interval)

        except Exception as e:
            print(f"[Diagnostics] Error in thread: {e}")
            import traceback

            traceback.print_exc()

        finally:
            print(f"\n{'='*60}")
            print(f"[Diagnostics] Thread stopped")
            print(f"[Diagnostics] Total iterations: {iteration}")
            print(f"{'='*60}\n")

    def stop(self):
        """Signal the thread to stop"""
        self.stop_event.set()


class FDMPrinterSimulator:
    """Simulates FDM 3D Printer with configurable scenarios"""

    SCENARIOS = {
        "normal": "Normal operation with baseline telemetry",
        "degradation": "Performance degradation (thermal drift, increased vibration)",
        "critical": "Critical failure with extruder jam or thermal runaway",
        "recovery": "Recovery mode returning to normal operation",
    }

    def __init__(self, device_id, iot_endpoint=None, cert_path=None):
        """Initialize simulator with device ID and configuration"""
        self.device_id = device_id
        self.scenario = "normal"
        self.mqtt_connection = None
        self.is_connected = False

        # Derive configuration from device ID and environment
        self.config = self._derive_config(device_id, iot_endpoint, cert_path)

        # Baseline metrics for FDM printer
        self.base_nozzle_temp = 245.0
        self.base_bed_temp = 110.0
        self.base_chamber_temp = 65.0
        self.base_vibration = 0.04
        self.base_extruder_velocity = 45.0
        self.base_extruder_torque = 0.85
        self.base_availability = 0.98
        self.base_performance = 0.94
        self.base_quality = 0.99

        # Current metrics (will vary based on scenario)
        self.current_metrics = self._init_metrics()

        # Maintenance counters
        self.nozzle_accumulated_time = 420.5
        self.filament_remaining = 154.2

        # Diagnostics thread
        self.diagnostics_thread = None
        self.diagnostics_thread_lock = threading.Lock()

    def _derive_config(self, device_id, iot_endpoint, cert_path):
        """Derive configuration from device ID"""
        # Extract device number from ID (e.g., FDM-PRNT-001 -> 001)
        device_num = device_id.split("-")[-1] if "-" in device_id else "001"
        device_int = int(device_num)

        # Derive facility and location from device number
        # Devices 001-099: Facility A
        # Devices 100-199: Facility B, etc.
        facility_letter = chr(65 + (device_int - 1) // 100)  # A, B, C, etc.
        building_id = f"FACILITY-{facility_letter}"

        # Derive floor (cycle through floors 1-5)
        floor = ((device_int - 1) % 5) + 1

        # Derive zone (A, B, C, D based on device number)
        zone_letter = chr(65 + ((device_int - 1) % 4))
        zone = f"Zone-{zone_letter}"

        # Get AWS region
        region = get_aws_region()

        # Validate AWS credentials only on the auto-discovery path (no --endpoint given).
        # When the endpoint is pre-baked (packaged zip), skip this — the IoT credential
        # provider role grants MQTT permissions only, not iot:ListThings.
        # Real credential validation happens at MQTT connect() time anyway.
        if not iot_endpoint and not os.environ.get("IOT_ENDPOINT"):
            if not validate_aws_credentials(region):
                print("\n❌ Cannot proceed without valid AWS credentials. Exiting.")
                sys.exit(1)

        # Get IoT endpoint - try multiple methods with fallbacks
        if not iot_endpoint:
            # First, check IOT_ENDPOINT environment variable
            iot_endpoint = os.environ.get("IOT_ENDPOINT")

            if not iot_endpoint:
                # Try to auto-discover from AWS
                print("Attempting to auto-discover IoT endpoint from AWS...")
                iot_endpoint = get_iot_endpoint(region)

            if not iot_endpoint:
                # Final fallback: prompt user
                print("\n⚠ IoT Endpoint could not be auto-discovered.")
                print("Please provide via:")
                print("  1. --endpoint parameter")
                print("  2. IOT_ENDPOINT environment variable")
                print(
                    f"     export IOT_ENDPOINT=YOUR_ACCOUNT.iot.{region}.amazonaws.com"
                )
                print("  3. Enter now:")
                iot_endpoint = input("IoT Endpoint: ").strip()
        else:
            print(f"Using provided IoT endpoint: {iot_endpoint}")

        # Get cert path from parameter or use default
        if not cert_path:
            cert_path = os.environ.get("CERT_PATH", f"certs/{device_id}")

        return {
            "iot_endpoint": iot_endpoint,
            "cert_path": cert_path,
            "building_id": building_id,
            "floor": floor,
            "zone": zone,
            "firmware_version": "v2.1.0",
        }

    def _init_metrics(self):
        """Initialize metrics at baseline"""
        return {
            "nozzle_temp": self.base_nozzle_temp,
            "bed_temp": self.base_bed_temp,
            "chamber_temp": self.base_chamber_temp,
            "vibration": self.base_vibration,
            "extruder_velocity": self.base_extruder_velocity,
            "extruder_torque": self.base_extruder_torque,
            "availability": self.base_availability,
            "performance": self.base_performance,
            "quality": self.base_quality,
            "x_axis_load": 15.0,
            "y_axis_load": 18.0,
            "z_axis_load": 5.0,
            "x_position": 120.0,
            "y_position": 85.5,
            "z_position": 12.0,
        }

    def connect(self):
        """Establish MQTT connection to AWS IoT Core"""
        try:
            cert_path = self.config.get("cert_path", f"certs/{self.device_id}")
            endpoint = self.config["iot_endpoint"]

            # Event callbacks
            def on_connection_interrupted(connection, error, **kwargs):
                print(f"Connection interrupted. error: {error}")
                self.is_connected = False

            def on_connection_resumed(
                connection, return_code, session_present, **kwargs
            ):
                print(
                    f"Connection resumed. return_code: {return_code} session_present: {session_present}"
                )
                self.is_connected = True

            # Create MQTT connection
            event_loop_group = io.EventLoopGroup(1)
            host_resolver = io.DefaultHostResolver(event_loop_group)
            client_bootstrap = io.ClientBootstrap(event_loop_group, host_resolver)

            self.mqtt_connection = mqtt_connection_builder.mtls_from_path(
                endpoint=endpoint,
                cert_filepath=f"{cert_path}/{self.device_id}-certificate.pem.crt",
                pri_key_filepath=f"{cert_path}/{self.device_id}-private.pem.key",
                client_bootstrap=client_bootstrap,
                ca_filepath=f"{cert_path}/AmazonRootCA1.pem",
                client_id=self.device_id,
                clean_session=False,
                keep_alive_secs=30,
                on_connection_interrupted=on_connection_interrupted,
                on_connection_resumed=on_connection_resumed,
            )

            print(f"Connecting to {endpoint} with client ID '{self.device_id}'...")
            connect_future = self.mqtt_connection.connect()
            connect_future.result()
            print("Connected!")
            self.is_connected = True

            # Subscribe to command topic
            command_topic = f"device/{self.device_id}/commands"
            print(f"Subscribing to topic '{command_topic}'...")
            subscribe_future, packet_id = self.mqtt_connection.subscribe(
                topic=command_topic,
                qos=mqtt.QoS.AT_LEAST_ONCE,
                callback=self._on_command_received,
            )
            subscribe_result = subscribe_future.result()
            print(f"Subscribed with {str(subscribe_result['qos'])}")

        except Exception as e:
            print(f"Error connecting: {e}")
            sys.exit(1)

    def _on_command_received(self, topic, payload, dup, qos, retain, **kwargs):
        """Handle commands from cloud"""
        try:
            print(f"\n{'='*60}")
            print(f"[COMMAND RECEIVED] Topic: {topic}")
            print(f"[COMMAND RECEIVED] Raw payload: {payload}")

            command = json.loads(payload)
            print(f"[COMMAND RECEIVED] Parsed: {json.dumps(command, indent=2)}")

            # Handle scenario changes
            if "scenario" in command:
                scenario = command["scenario"]
                print(f"[COMMAND RECEIVED] Switching to scenario: {scenario}")
                self.set_scenario(scenario)
            # Handle diagnostics commands
            elif "command" in command:
                cmd = command["command"]
                if cmd == "start_diagnostics":
                    print(f"[COMMAND RECEIVED] Starting diagnostics mode")
                    self.start_diagnostics()
                elif cmd == "stop_diagnostics":
                    print(f"[COMMAND RECEIVED] Stopping diagnostics mode")
                    self.stop_diagnostics()
                else:
                    print(f"[COMMAND RECEIVED] WARNING: Unknown command: {cmd}")
            else:
                print(
                    f"[COMMAND RECEIVED] WARNING: No 'scenario' or 'command' field found"
                )
                print(f"[COMMAND RECEIVED] Available fields: {list(command.keys())}")

            print(f"{'='*60}\n")

        except Exception as e:
            print(f"\n[COMMAND ERROR] Failed to process command: {e}")
            import traceback

            traceback.print_exc()
            print()

    def set_scenario(self, scenario):
        """Change operational scenario"""
        if scenario not in self.SCENARIOS:
            print(f"Unknown scenario: {scenario}")
            return

        print(f"\n{'='*60}")
        print(f"SWITCHING TO SCENARIO: {scenario.upper()}")
        print(f"Description: {self.SCENARIOS[scenario]}")
        print(f"{'='*60}\n")

        self.scenario = scenario
        self.current_metrics = self._init_metrics()

    def start_diagnostics(self):
        """Start diagnostics mode in separate thread"""
        with self.diagnostics_thread_lock:
            if self.diagnostics_thread and self.diagnostics_thread.is_alive():
                print("Diagnostics already running")
                return

            # Create and start diagnostics thread
            self.diagnostics_thread = DiagnosticsThread(self, self.device_id)
            self.diagnostics_thread.start()

    def stop_diagnostics(self):
        """Stop diagnostics thread"""
        with self.diagnostics_thread_lock:
            if not self.diagnostics_thread or not self.diagnostics_thread.is_alive():
                print("Diagnostics not running")
                return

            # Signal thread to stop
            self.diagnostics_thread.stop()
            # Wait for thread to complete
            self.diagnostics_thread.join(timeout=5.0)

    def generate_diagnostics(self):
        """Generate comprehensive diagnostics data based on current scenario"""
        timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

        # Base values that vary by scenario
        if self.scenario == "normal":
            mcu_temp_base = 48.3
            cpu_usage_base = 34.2
            stepper_temp_variance = 2.0
            error_count = 0
            warning_count = random.randint(20, 25)
        elif self.scenario == "degradation":
            mcu_temp_base = 52.5
            cpu_usage_base = 45.8
            stepper_temp_variance = 5.0
            error_count = random.randint(1, 3)
            warning_count = random.randint(30, 40)
        elif self.scenario == "critical":
            mcu_temp_base = 68.2
            cpu_usage_base = 78.5
            stepper_temp_variance = 15.0
            error_count = random.randint(5, 15)
            warning_count = random.randint(50, 80)
        else:  # recovery
            mcu_temp_base = 50.1
            cpu_usage_base = 38.5
            stepper_temp_variance = 3.0
            error_count = random.randint(0, 2)
            warning_count = random.randint(25, 35)

        diagnostics = {
            "printer_id": self.device_id,
            "timestamp": timestamp,
            "diagnosis_type": "DEEP_MCU_DIAGNOSTICS",
            "diagnosis_interval_seconds": 5,  # Diagnostics thread interval
            # MCU Core Metrics
            "mcu_core_temp_celsius": round(
                mcu_temp_base + random.uniform(-2.0, 2.0), 1
            ),
            "mcu_cpu_usage_percent": round(
                cpu_usage_base + random.uniform(-5.0, 5.0), 1
            ),
            "mcu_cpu_clock_mhz": 168.0,
            "mcu_ram_used_kb": round(42.8 + random.uniform(-5.0, 10.0), 1),
            "mcu_ram_total_kb": 128.0,
            "mcu_flash_used_kb": round(234.5 + random.uniform(-1.0, 1.0), 1),
            "mcu_flash_total_kb": 512.0,
            "mcu_uptime_hours": round(847.3 + random.uniform(0, 0.1), 1),
            "mcu_reset_reason": "POWER_ON",
            "mcu_watchdog_triggers_count": (
                0 if self.scenario != "critical" else random.randint(0, 2)
            ),
            "mcu_loop_time_avg_microseconds": int(125 + random.uniform(-10, 50)),
            "mcu_loop_time_max_microseconds": int(483 + random.uniform(-50, 200)),
            "mcu_interrupt_latency_microseconds": int(12 + random.uniform(-2, 10)),
            # X Stepper Motor
            "x_stepper_driver_temp_celsius": round(
                52.1 + random.uniform(-stepper_temp_variance, stepper_temp_variance), 1
            ),
            "x_stepper_current_ma": 1200,
            "x_stepper_current_rms_ma": int(850 + random.uniform(-50, 50)),
            "x_stepper_microsteps": 16,
            "x_stepper_step_count_total": int(45829341 + random.randint(0, 10000)),
            "x_stepper_missed_steps_count": (
                3 if self.scenario == "normal" else random.randint(5, 50)
            ),
            "x_stepper_stall_guard_value": int(42 + random.uniform(-5, 5)),
            "x_stepper_pwm_duty_percent": round(67.3 + random.uniform(-5.0, 5.0), 1),
            # Y Stepper Motor
            "y_stepper_driver_temp_celsius": round(
                54.7 + random.uniform(-stepper_temp_variance, stepper_temp_variance), 1
            ),
            "y_stepper_current_ma": 1200,
            "y_stepper_current_rms_ma": int(860 + random.uniform(-50, 50)),
            "y_stepper_microsteps": 16,
            "y_stepper_step_count_total": int(38291047 + random.randint(0, 10000)),
            "y_stepper_missed_steps_count": (
                1 if self.scenario == "normal" else random.randint(3, 40)
            ),
            "y_stepper_stall_guard_value": int(45 + random.uniform(-5, 5)),
            "y_stepper_pwm_duty_percent": round(68.1 + random.uniform(-5.0, 5.0), 1),
            # Z Stepper Motor
            "z_stepper_driver_temp_celsius": round(
                45.2 + random.uniform(-stepper_temp_variance, stepper_temp_variance), 1
            ),
            "z_stepper_current_ma": 800,
            "z_stepper_current_rms_ma": int(565 + random.uniform(-30, 30)),
            "z_stepper_microsteps": 16,
            "z_stepper_step_count_total": int(12847392 + random.randint(0, 5000)),
            "z_stepper_missed_steps_count": (
                0 if self.scenario == "normal" else random.randint(0, 10)
            ),
            "z_stepper_stall_guard_value": int(58 + random.uniform(-5, 5)),
            "z_stepper_pwm_duty_percent": round(45.8 + random.uniform(-5.0, 5.0), 1),
            # Extruder Stepper Motor
            "extruder_stepper_driver_temp_celsius": round(
                58.9
                + random.uniform(-stepper_temp_variance, stepper_temp_variance * 1.5),
                1,
            ),
            "extruder_stepper_current_ma": 1000,
            "extruder_stepper_current_rms_ma": int(707 + random.uniform(-50, 50)),
            "extruder_stepper_microsteps": 16,
            "extruder_stepper_step_count_total": int(
                89473621 + random.randint(0, 20000)
            ),
            "extruder_stepper_missed_steps_count": (
                12 if self.scenario == "normal" else random.randint(20, 100)
            ),
            "extruder_stepper_stall_guard_value": int(38 + random.uniform(-5, 10)),
            "extruder_stepper_pwm_duty_percent": round(
                72.4 + random.uniform(-5.0, 5.0), 1
            ),
            # Nozzle Heater
            "nozzle_heater_pwm_percent": round(48.3 + random.uniform(-10.0, 10.0), 1),
            "nozzle_heater_power_watts": round(28.7 + random.uniform(-5.0, 5.0), 1),
            "nozzle_thermistor_adc_raw": int(2847 + random.uniform(-200, 200)),
            "nozzle_thermistor_resistance_ohms": round(
                98234.5 + random.uniform(-5000, 5000), 1
            ),
            "nozzle_pid_p_term": round(12.4 + random.uniform(-2.0, 2.0), 1),
            "nozzle_pid_i_term": round(8.2 + random.uniform(-1.5, 1.5), 1),
            "nozzle_pid_d_term": round(-1.3 + random.uniform(-0.5, 0.5), 1),
            "nozzle_pid_output": round(48.3 + random.uniform(-10.0, 10.0), 1),
            # Bed Heater
            "bed_heater_pwm_percent": round(35.2 + random.uniform(-8.0, 8.0), 1),
            "bed_heater_power_watts": round(84.5 + random.uniform(-15.0, 15.0), 1),
            "bed_thermistor_adc_raw": int(3124 + random.uniform(-150, 150)),
            "bed_thermistor_resistance_ohms": round(
                145678.2 + random.uniform(-8000, 8000), 1
            ),
            "bed_pid_p_term": round(8.9 + random.uniform(-1.5, 1.5), 1),
            "bed_pid_i_term": round(5.3 + random.uniform(-1.0, 1.0), 1),
            "bed_pid_d_term": round(-0.8 + random.uniform(-0.3, 0.3), 1),
            "bed_pid_output": round(35.2 + random.uniform(-8.0, 8.0), 1),
            # Chamber
            "chamber_thermistor_adc_raw": int(2456 + random.uniform(-100, 100)),
            "chamber_thermistor_resistance_ohms": round(
                78945.3 + random.uniform(-4000, 4000), 1
            ),
            # PSU (Power Supply Unit)
            "psu_voltage_24v_rail": round(24.12 + random.uniform(-0.2, 0.2), 2),
            "psu_voltage_12v_rail": round(12.04 + random.uniform(-0.1, 0.1), 2),
            "psu_voltage_5v_rail": round(5.02 + random.uniform(-0.05, 0.05), 2),
            "psu_voltage_3v3_rail": round(3.31 + random.uniform(-0.03, 0.03), 2),
            "psu_current_total_amps": round(8.45 + random.uniform(-1.0, 1.5), 2),
            "psu_current_heaters_amps": round(4.73 + random.uniform(-0.5, 1.0), 2),
            "psu_current_motors_amps": round(2.84 + random.uniform(-0.3, 0.5), 2),
            "psu_current_logic_amps": round(0.88 + random.uniform(-0.1, 0.1), 2),
            "psu_temp_celsius": round(42.8 + random.uniform(-3.0, 8.0), 1),
            "psu_fan_rpm": int(2340 + random.uniform(-200, 300)),
            # Cooling Fans
            "cooling_fan_hotend_rpm": int(4850 + random.uniform(-300, 500)),
            "cooling_fan_hotend_pwm_percent": round(
                65.0 + random.uniform(-5.0, 10.0), 1
            ),
            "cooling_fan_part_rpm": int(3420 + random.uniform(-200, 400)),
            "cooling_fan_part_pwm_percent": round(45.0 + random.uniform(-5.0, 10.0), 1),
            "cooling_fan_board_rpm": int(2150 + random.uniform(-150, 250)),
            "cooling_fan_board_pwm_percent": round(30.0 + random.uniform(-3.0, 5.0), 1),
            # Endstops and Sensors
            "x_endstop_min_state": random.choice([True, False]),
            "x_endstop_max_state": False,
            "y_endstop_min_state": random.choice([True, False]),
            "y_endstop_max_state": False,
            "z_endstop_min_state": True,
            "z_endstop_max_state": False,
            "z_probe_triggered": False,
            "z_probe_adc_raw": int(1234 + random.uniform(-100, 100)),
            "filament_sensor_triggered": True,
            "filament_sensor_adc_raw": int(3456 + random.uniform(-200, 200)),
            "filament_runout_detected": (
                False if self.scenario != "critical" else random.choice([True, False])
            ),
            # Accelerometer
            "accelerometer_x_raw": int(124 + random.uniform(-50, 50)),
            "accelerometer_y_raw": int(-87 + random.uniform(-50, 50)),
            "accelerometer_z_raw": int(1048 + random.uniform(-100, 100)),
            "accelerometer_range_g": 8,
            "accelerometer_sample_rate_hz": 1000,
            # Communication Buses
            "uart_rx_buffer_usage_percent": round(12.3 + random.uniform(-5.0, 10.0), 1),
            "uart_tx_buffer_usage_percent": round(8.7 + random.uniform(-3.0, 8.0), 1),
            "uart_overrun_errors_count": (
                0 if self.scenario == "normal" else random.randint(0, 5)
            ),
            "uart_framing_errors_count": (
                0 if self.scenario == "normal" else random.randint(0, 3)
            ),
            "i2c_bus_errors_count": (
                0 if self.scenario == "normal" else random.randint(0, 5)
            ),
            "i2c_transactions_total": int(89472 + random.randint(0, 1000)),
            "i2c_timeout_count": (
                0 if self.scenario == "normal" else random.randint(0, 2)
            ),
            "spi_bus_errors_count": (
                0 if self.scenario == "normal" else random.randint(0, 3)
            ),
            "spi_transactions_total": int(234891 + random.randint(0, 5000)),
            # SD Card
            "sdcard_present": True,
            "sdcard_read_errors_count": (
                0 if self.scenario != "critical" else random.randint(0, 5)
            ),
            "sdcard_write_errors_count": (
                0 if self.scenario != "critical" else random.randint(0, 3)
            ),
            "sdcard_bytes_read_mb": round(234.8 + random.uniform(0, 10.0), 1),
            "sdcard_bytes_written_mb": round(45.2 + random.uniform(0, 2.0), 1),
            # Motion Planner
            "motion_planner_queue_size": 32,
            "motion_planner_queue_usage": int(18 + random.uniform(-5, 10)),
            "motion_planner_queue_peak": 31,
            "motion_planner_buffer_underruns_count": (
                0 if self.scenario != "critical" else random.randint(0, 8)
            ),
            # G-code Command Queue
            "gcode_command_queue_size": 16,
            "gcode_command_queue_usage": int(4 + random.uniform(-2, 8)),
            "gcode_commands_processed_total": int(1847392 + random.randint(0, 10000)),
            "gcode_checksum_errors_count": (
                2 if self.scenario == "normal" else random.randint(3, 20)
            ),
            # EEPROM
            "eeprom_write_cycles_count": int(847 + random.randint(0, 10)),
            "eeprom_crc_errors_count": (
                0 if self.scenario != "critical" else random.randint(0, 2)
            ),
            "eeprom_last_write_timestamp": "2026-01-20T14:23:11Z",
            # Firmware Info
            "firmware_version": "v2.1.0",
            "firmware_build_date": "2025-12-15",
            "firmware_git_hash": "a3f8b2c",
            "bootloader_version": "v1.3.2",
            # Error and Warning Logs
            "error_log_entries_count": error_count,
            "warning_log_entries_count": warning_count,
            "last_error_code": (
                "E000" if error_count == 0 else f"E{random.randint(100, 999)}"
            ),
            "last_error_timestamp": "2026-01-19T08:15:33Z",
        }

        return diagnostics

    def generate_telemetry(self):
        """Generate telemetry data based on current scenario"""
        timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

        # Update metrics based on scenario
        if self.scenario == "normal":
            self._update_normal_metrics()
        elif self.scenario == "degradation":
            self._update_degradation_metrics()
        elif self.scenario == "critical":
            self._update_critical_metrics()
        elif self.scenario == "recovery":
            self._update_recovery_metrics()

        # Get thermal status
        nozzle_status, nozzle_msg = self._get_thermal_status("nozzle")
        bed_status, bed_msg = self._get_thermal_status("bed")
        chamber_status, chamber_msg = self._get_thermal_status("chamber")

        # Build telemetry message matching the FDM printer schema
        telemetry = {
            "printer_id": self.device_id,
            "timestamp": timestamp,
            "thermal_and_environmental": {
                "nozzle_temperature": {
                    "value": round(self.current_metrics["nozzle_temp"], 2),
                    "unit": "CELSIUS",
                    "status": nozzle_status,
                },
                "bed_temperature": {
                    "value": round(self.current_metrics["bed_temp"], 2),
                    "unit": "CELSIUS",
                    "status": bed_status,
                },
                "chamber_temperature": {
                    "value": round(self.current_metrics["chamber_temp"], 2),
                    "unit": "CELSIUS",
                    "status": chamber_status,
                },
            },
            "mechanical_and_motion_health": {
                "axis_load": {
                    "x_axis": round(self.current_metrics["x_axis_load"], 1),
                    "y_axis": round(self.current_metrics["y_axis_load"], 1),
                    "z_axis": round(self.current_metrics["z_axis_load"], 1),
                    "unit": "PERCENT",
                },
                "vibration_rms": {
                    "value": round(self.current_metrics["vibration"], 3),
                    "unit": "G",
                    "threshold_exceeded": self.current_metrics["vibration"] > 0.1,
                },
                "position_actual": {
                    "x": round(self.current_metrics["x_position"], 3),
                    "y": round(self.current_metrics["y_position"], 3),
                    "z": round(self.current_metrics["z_position"], 3),
                    "unit": "MILLIMETER",
                },
            },
            "extrusion_and_material_feed": {
                "extruder_rotary_velocity": {
                    "value": round(self.current_metrics["extruder_velocity"], 1),
                    "unit": "REVOLUTION/MINUTE",
                },
                "extruder_torque": {
                    "value": round(self.current_metrics["extruder_torque"], 2),
                    "unit": "NEWTON_METER",
                    "load_pct": int(
                        (self.current_metrics["extruder_torque"] / 1.3) * 100
                    ),
                },
                "maintenance_metrics": {
                    "nozzle_accumulated_time": round(self.nozzle_accumulated_time, 1),
                    "filament_remaining_meters": round(self.filament_remaining, 1),
                    "service_interval_hours": 1000,
                },
            },
            "status_and_operational_metrics": {
                "execution_state": self._get_execution_state(),
                "controller_mode": "AUTOMATIC",
                "system_condition": {
                    "level": self._get_condition_level(),
                    "native_code": self._get_native_code(),
                    "description": self._get_condition_description(),
                },
                "overall_equipment_effectiveness": {
                    "availability": round(self.current_metrics["availability"], 2),
                    "performance": round(self.current_metrics["performance"], 2),
                    "quality": round(self.current_metrics["quality"], 2),
                },
            },
            # Include location for compatibility with backend
            "location": {
                "building_id": self.config.get("building_id", "FACILITY-A"),
                "floor": self.config.get("floor", 1),
                "zone": self.config.get("zone", "Zone-A"),
            },
            "metadata": {
                "firmware_version": self.config.get("firmware_version", "v2.1.0")
            },
        }

        # Add messages if present
        if nozzle_msg:
            telemetry["thermal_and_environmental"]["nozzle_temperature"][
                "message"
            ] = nozzle_msg
        if bed_msg:
            telemetry["thermal_and_environmental"]["bed_temperature"][
                "message"
            ] = bed_msg
        if chamber_msg:
            telemetry["thermal_and_environmental"]["chamber_temperature"][
                "message"
            ] = chamber_msg

        return telemetry

    def _update_normal_metrics(self):
        """Normal operation with minor variations"""
        self.current_metrics["nozzle_temp"] = self.base_nozzle_temp + random.uniform(
            -2.0, 2.0
        )
        self.current_metrics["bed_temp"] = self.base_bed_temp + random.uniform(
            -1.5, 1.5
        )
        self.current_metrics["chamber_temp"] = self.base_chamber_temp + random.uniform(
            -1.0, 1.0
        )
        self.current_metrics["vibration"] = self.base_vibration + random.uniform(
            -0.005, 0.005
        )
        self.current_metrics["extruder_velocity"] = (
            self.base_extruder_velocity + random.uniform(-2.0, 2.0)
        )
        self.current_metrics["extruder_torque"] = (
            self.base_extruder_torque + random.uniform(-0.05, 0.05)
        )

        # Axis loads vary slightly during normal printing
        self.current_metrics["x_axis_load"] = 15.0 + random.uniform(-2.0, 2.0)
        self.current_metrics["y_axis_load"] = 18.0 + random.uniform(-2.0, 2.0)
        self.current_metrics["z_axis_load"] = 5.0 + random.uniform(-0.5, 0.5)

        # Positions change during printing
        self.current_metrics["x_position"] += random.uniform(-1.0, 1.0)
        self.current_metrics["y_position"] += random.uniform(-1.0, 1.0)
        self.current_metrics["z_position"] += random.uniform(0, 0.2)

        # OEE near baseline
        self.current_metrics["availability"] = self.base_availability + random.uniform(
            -0.01, 0.01
        )
        self.current_metrics["performance"] = self.base_performance + random.uniform(
            -0.02, 0.01
        )
        self.current_metrics["quality"] = self.base_quality + random.uniform(
            -0.005, 0.005
        )

        # Maintenance counters
        self.nozzle_accumulated_time += random.uniform(0.01, 0.03)
        self.filament_remaining -= random.uniform(0.05, 0.15)

    def _update_degradation_metrics(self):
        """Degradation scenario - thermal drift, increased vibration"""
        # Thermal drift
        self.current_metrics["nozzle_temp"] = self.base_nozzle_temp + random.uniform(
            -5.0, 8.0
        )
        self.current_metrics["bed_temp"] = self.base_bed_temp + random.uniform(
            -3.0, 5.0
        )
        self.current_metrics["chamber_temp"] = self.base_chamber_temp + random.uniform(
            2.0, 10.0
        )

        # Gradually increase vibration
        target_vibration = 0.08
        self.current_metrics["vibration"] = min(
            target_vibration,
            self.current_metrics["vibration"] + random.uniform(0.002, 0.008),
        )

        # Extruder showing strain
        self.current_metrics["extruder_velocity"] = (
            self.base_extruder_velocity + random.uniform(-5.0, 3.0)
        )
        self.current_metrics["extruder_torque"] = min(
            1.1, self.base_extruder_torque + random.uniform(0.05, 0.15)
        )

        # Higher axis loads
        self.current_metrics["x_axis_load"] = 20.0 + random.uniform(-2.0, 5.0)
        self.current_metrics["y_axis_load"] = 25.0 + random.uniform(-2.0, 5.0)
        self.current_metrics["z_axis_load"] = 8.0 + random.uniform(-1.0, 2.0)

        # Positions still updating
        self.current_metrics["x_position"] += random.uniform(-1.5, 1.5)
        self.current_metrics["y_position"] += random.uniform(-1.5, 1.5)
        self.current_metrics["z_position"] += random.uniform(0, 0.2)

        # Degraded OEE
        target_availability = 0.95
        target_performance = 0.88
        target_quality = 0.96

        self.current_metrics["availability"] = max(
            target_availability,
            self.current_metrics["availability"] - random.uniform(0.005, 0.015),
        )
        self.current_metrics["performance"] = max(
            target_performance,
            self.current_metrics["performance"] - random.uniform(0.008, 0.02),
        )
        self.current_metrics["quality"] = max(
            target_quality,
            self.current_metrics["quality"] - random.uniform(0.003, 0.01),
        )

        # Maintenance counters
        self.nozzle_accumulated_time += random.uniform(0.02, 0.05)
        self.filament_remaining -= random.uniform(0.1, 0.25)

    def _update_critical_metrics(self):
        """Critical failure scenario - extruder jam or thermal runaway"""
        # Thermal issues
        self.current_metrics["nozzle_temp"] = self.base_nozzle_temp + random.uniform(
            -15.0, 25.0
        )
        self.current_metrics["bed_temp"] = self.base_bed_temp + random.uniform(
            -10.0, 15.0
        )
        self.current_metrics["chamber_temp"] = self.base_chamber_temp + random.uniform(
            10.0, 20.0
        )

        # High vibration
        self.current_metrics["vibration"] = random.uniform(0.12, 0.18)

        # Extruder problems
        self.current_metrics["extruder_velocity"] = random.uniform(
            10.0, 30.0
        )  # Erratic
        self.current_metrics["extruder_torque"] = random.uniform(
            1.15, 1.25
        )  # Over spec

        # Very high axis loads
        self.current_metrics["x_axis_load"] = random.uniform(35.0, 50.0)
        self.current_metrics["y_axis_load"] = random.uniform(40.0, 55.0)
        self.current_metrics["z_axis_load"] = random.uniform(15.0, 25.0)

        # Positions may be stuck or erratic
        self.current_metrics["x_position"] += random.uniform(-0.5, 0.5)
        self.current_metrics["y_position"] += random.uniform(-0.5, 0.5)
        self.current_metrics["z_position"] += random.uniform(-0.1, 0.1)

        # Poor OEE
        self.current_metrics["availability"] = random.uniform(0.70, 0.85)
        self.current_metrics["performance"] = random.uniform(0.60, 0.75)
        self.current_metrics["quality"] = random.uniform(0.75, 0.88)

        # Maintenance counters
        self.nozzle_accumulated_time += random.uniform(0.03, 0.07)
        self.filament_remaining -= random.uniform(0.0, 0.1)  # May be jammed

    def _update_recovery_metrics(self):
        """Recovery to normal operation"""
        # Gradually return thermal to baseline
        if abs(self.current_metrics["nozzle_temp"] - self.base_nozzle_temp) > 1.0:
            self.current_metrics["nozzle_temp"] += (
                self.base_nozzle_temp - self.current_metrics["nozzle_temp"]
            ) * 0.2
        else:
            self.current_metrics["nozzle_temp"] = (
                self.base_nozzle_temp + random.uniform(-1.0, 1.0)
            )

        if abs(self.current_metrics["bed_temp"] - self.base_bed_temp) > 1.0:
            self.current_metrics["bed_temp"] += (
                self.base_bed_temp - self.current_metrics["bed_temp"]
            ) * 0.2
        else:
            self.current_metrics["bed_temp"] = self.base_bed_temp + random.uniform(
                -1.0, 1.0
            )

        if abs(self.current_metrics["chamber_temp"] - self.base_chamber_temp) > 1.0:
            self.current_metrics["chamber_temp"] += (
                self.base_chamber_temp - self.current_metrics["chamber_temp"]
            ) * 0.2
        else:
            self.current_metrics["chamber_temp"] = (
                self.base_chamber_temp + random.uniform(-0.5, 0.5)
            )

        # Reduce vibration
        self.current_metrics["vibration"] = max(
            self.base_vibration,
            self.current_metrics["vibration"] - random.uniform(0.01, 0.02),
        )

        # Normalize extruder
        self.current_metrics["extruder_velocity"] = (
            self.base_extruder_velocity + random.uniform(-3.0, 3.0)
        )
        self.current_metrics["extruder_torque"] = min(
            self.base_extruder_torque + 0.1,
            max(
                self.base_extruder_torque - 0.1,
                self.current_metrics["extruder_torque"]
                + (self.base_extruder_torque - self.current_metrics["extruder_torque"])
                * 0.3,
            ),
        )

        # Reduce axis loads
        self.current_metrics["x_axis_load"] = max(
            15.0, self.current_metrics["x_axis_load"] - random.uniform(2.0, 5.0)
        )
        self.current_metrics["y_axis_load"] = max(
            18.0, self.current_metrics["y_axis_load"] - random.uniform(2.0, 5.0)
        )
        self.current_metrics["z_axis_load"] = max(
            5.0, self.current_metrics["z_axis_load"] - random.uniform(1.0, 2.0)
        )

        # Positions normalizing
        self.current_metrics["x_position"] += random.uniform(-1.0, 1.0)
        self.current_metrics["y_position"] += random.uniform(-1.0, 1.0)
        self.current_metrics["z_position"] += random.uniform(0, 0.15)

        # Improving OEE
        self.current_metrics["availability"] = min(
            self.base_availability,
            self.current_metrics["availability"] + random.uniform(0.01, 0.03),
        )
        self.current_metrics["performance"] = min(
            self.base_performance,
            self.current_metrics["performance"] + random.uniform(0.015, 0.04),
        )
        self.current_metrics["quality"] = min(
            self.base_quality,
            self.current_metrics["quality"] + random.uniform(0.01, 0.02),
        )

        # Maintenance counters
        self.nozzle_accumulated_time += random.uniform(0.01, 0.03)
        self.filament_remaining -= random.uniform(0.05, 0.15)

    def _get_thermal_status(self, component):
        """Get thermal status for a component"""
        if component == "nozzle":
            temp = self.current_metrics["nozzle_temp"]
            target = self.base_nozzle_temp
            tolerance = 5.0
        elif component == "bed":
            temp = self.current_metrics["bed_temp"]
            target = self.base_bed_temp
            tolerance = 3.0
        else:  # chamber
            temp = self.current_metrics["chamber_temp"]
            target = self.base_chamber_temp
            tolerance = 5.0

        diff = abs(temp - target)

        if self.scenario == "critical":
            return "CRITICAL", f"Temperature deviation: {diff:.1f}°C"
        elif diff > tolerance * 1.5:
            return "WARNING", f"High deviation: {diff:.1f}°C"
        elif diff > tolerance:
            return "WARNING", f"Slight deviation: {diff:.1f}°C"
        else:
            return "NORMAL", None

    def _get_execution_state(self):
        """Get execution state based on scenario"""
        if self.scenario == "critical":
            return "FAULT"
        elif self.scenario == "normal" or self.scenario == "degradation":
            return "ACTIVE"
        else:  # recovery
            return "ACTIVE"

    def _get_condition_level(self):
        """Get system condition level"""
        if self.scenario == "critical":
            return "FAULT"
        elif self.scenario == "degradation":
            return "WARNING"
        else:
            return "NORMAL"

    def _get_native_code(self):
        """Get native error code"""
        if self.scenario == "critical":
            return "E503"
        elif self.scenario == "degradation":
            return "W201"
        else:
            return "0"

    def _get_condition_description(self):
        """Get condition description"""
        if self.scenario == "critical":
            return "Extruder jam detected - thermal runaway protection triggered"
        elif self.scenario == "degradation":
            return "Performance degradation - thermal stability warning"
        else:
            return "System performing within nominal parameters"

    def publish_telemetry(self, telemetry):
        """Publish telemetry to AWS IoT Core"""
        if not self.is_connected:
            print("Not connected to IoT Core")
            return False

        topic = f"device/{self.device_id}/telemetry"
        payload = json.dumps(telemetry)

        try:
            self.mqtt_connection.publish(
                topic=topic, payload=payload, qos=mqtt.QoS.AT_LEAST_ONCE
            )
            return True
        except Exception as e:
            print(f"Error publishing: {e}")
            return False

    def publish_diagnostics(self, diagnostics):
        """Publish diagnostics to AWS IoT Core"""
        if not self.is_connected:
            print("Not connected to IoT Core")
            return False

        topic = f"device/{self.device_id}/diagnostics"
        payload = json.dumps(diagnostics)

        try:
            self.mqtt_connection.publish(
                topic=topic, payload=payload, qos=mqtt.QoS.AT_LEAST_ONCE
            )
            return True
        except Exception as e:
            print(f"Error publishing diagnostics: {e}")
            return False

    def run(self, interval=1):
        """Run simulator continuously"""
        print(f"\n{'='*60}")
        print(f"FDM 3D Printer Simulator Started")
        print(f"Device ID: {self.device_id}")
        print(f"Facility: {self.config.get('building_id', 'FACILITY-A')}")
        print(
            f"Location: Floor {self.config.get('floor', 1)}, {self.config.get('zone', 'Zone-A')}"
        )
        print(f"Telemetry Interval: {interval} seconds")
        print(f"Diagnostics Interval: 5 seconds (when active)")
        print(f"{'='*60}\n")

        print("Available commands:")
        print("  Press 1: Normal operation")
        print("  Press 2: Degradation mode")
        print("  Press 3: Critical failure")
        print("  Press 4: Recovery mode")
        print("  Press q: Quit\n")

        try:
            iteration = 0

            while True:
                # Generate and publish telemetry
                telemetry = self.generate_telemetry()
                success = self.publish_telemetry(telemetry)

                if success:
                    iteration += 1
                    thermal = telemetry["thermal_and_environmental"]
                    oee = telemetry["status_and_operational_metrics"][
                        "overall_equipment_effectiveness"
                    ]
                    vibration = telemetry["mechanical_and_motion_health"][
                        "vibration_rms"
                    ]
                    state = telemetry["status_and_operational_metrics"][
                        "execution_state"
                    ]

                    # Check if diagnostics thread is running
                    diag_status = ""
                    with self.diagnostics_thread_lock:
                        if (
                            self.diagnostics_thread
                            and self.diagnostics_thread.is_alive()
                        ):
                            diag_status = " | DIAG: ACTIVE"

                    print(
                        f"[{datetime.now().strftime('%H:%M:%S')}] "
                        f"Iteration {iteration} | Scenario: {self.scenario.upper()} | "
                        f"Nozzle: {thermal['nozzle_temperature']['value']:.1f}°C | "
                        f"OEE: {(oee['availability']*oee['performance']*oee['quality']):.1%} | "
                        f"Vib: {vibration['value']:.3f}G | "
                        f"State: {state}{diag_status}"
                    )

                    # Show warnings if any
                    condition = telemetry["status_and_operational_metrics"][
                        "system_condition"
                    ]
                    if condition["level"] != "NORMAL":
                        print(f"  ⚠️  {condition['level']}: {condition['description']}")

                # Wait for next interval
                time.sleep(interval)

        except KeyboardInterrupt:
            print("\n\nShutting down simulator...")
            self.disconnect()

    def disconnect(self):
        """Disconnect from AWS IoT Core and clean up threads"""
        # Stop diagnostics thread if running
        with self.diagnostics_thread_lock:
            if self.diagnostics_thread and self.diagnostics_thread.is_alive():
                print("Stopping diagnostics thread...")
                self.diagnostics_thread.stop()
                self.diagnostics_thread.join(timeout=5.0)

        # Disconnect main MQTT connection
        if self.mqtt_connection:
            print("Disconnecting...")
            disconnect_future = self.mqtt_connection.disconnect()
            disconnect_future.result()
            print("Disconnected!")


def main():
    parser = argparse.ArgumentParser(
        description="FDM 3D Printer Simulator for Smart Products Demo",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  # Simplest usage - auto-discovers region and IoT endpoint (requires AWS credentials):
  python simulator.py --device-id FDM-PRNT-001
  
  # With custom interval and scenario:
  python simulator.py --device-id FDM-PRNT-002 --interval 60 --scenario degradation
  
  # Override region (default: us-west-2):
  export AWS_REGION=us-east-1
  python simulator.py --device-id FDM-PRNT-001
  
  # Manual endpoint specification (skips auto-discovery):
  python simulator.py --device-id FDM-PRNT-001 --endpoint YOUR_ACCOUNT.iot.us-west-2.amazonaws.com
  
  # Custom certificate path:
  python simulator.py --device-id FDM-PRNT-001 --cert-path ./certs/FDM-PRNT-001

Auto-Discovery:
  The simulator automatically detects:
  - AWS Region: from AWS_REGION or AWS_DEFAULT_REGION (default: us-west-2)
  - IoT Endpoint: via AWS IoT API (requires AWS credentials)
  
  If auto-discovery fails, you'll be prompted to enter the endpoint manually.
        """,
    )

    parser.add_argument(
        "--device-id", required=True, help="Device ID (e.g., FDM-PRNT-001)"
    )

    parser.add_argument(
        "--interval",
        type=int,
        default=1,
        help="Telemetry publish interval in seconds (default: 1)",
    )

    parser.add_argument(
        "--scenario",
        choices=["normal", "degradation", "critical", "recovery"],
        default="normal",
        help="Initial operational scenario (default: normal)",
    )

    parser.add_argument(
        "--endpoint",
        help="AWS IoT Core endpoint (optional - will be auto-discovered if not provided)",
    )

    parser.add_argument(
        "--cert-path", help="Certificate path (default: certs/{device_id})"
    )

    args = parser.parse_args()

    # Create and run simulator
    simulator = FDMPrinterSimulator(args.device_id, args.endpoint, args.cert_path)
    simulator.set_scenario(args.scenario)
    simulator.connect()
    simulator.run(interval=args.interval)


if __name__ == "__main__":
    main()
