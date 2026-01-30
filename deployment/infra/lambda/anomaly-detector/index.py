import json
import os
import boto3
import time
import uuid

dynamodb = boto3.resource('dynamodb')
sns = boto3.client('sns')

DEVICE_STATE_TABLE = os.environ['DEVICE_STATE_TABLE']
ALERTS_TABLE = os.environ['ALERTS_TABLE']
ALERT_TOPIC_ARN = os.environ['ALERT_TOPIC_ARN']

def lambda_handler(event, context):
    print(f"Event: {json.dumps(event)}")
    
    printer_id = event.get('printer_id', event.get('device_id', 'UNKNOWN'))
    thermal = event.get('thermal_and_environmental', {})
    mechanical = event.get('mechanical_and_motion_health', {})
    extrusion = event.get('extrusion_and_material_feed', {})
    status = event.get('status_and_operational_metrics', {})
    
    alerts = []
    
    # Thermal anomalies - Nozzle temperature
    nozzle_temp = thermal.get('nozzle_temperature', {})
    nozzle_value = nozzle_temp.get('value', 0)
    nozzle_status = nozzle_temp.get('status', 'NORMAL')
    
    if nozzle_status in ['WARNING', 'FAULT'] or not (240 <= nozzle_value <= 250):
        severity = 'CRITICAL' if nozzle_status == 'FAULT' or nozzle_value < 230 or nozzle_value > 260 else 'MEDIUM'
        alerts.append({
            'type': 'NOZZLE_TEMPERATURE_ANOMALY',
            'severity': severity,
            'message': f'Nozzle temperature {nozzle_status}: {nozzle_value:.1f}°C',
            'confidence': 0.92,
            'recommended_action': 'Check heating element and temperature sensor. Pause print if critical.'
        })
    
    # Thermal anomalies - Bed temperature
    bed_temp = thermal.get('bed_temperature', {})
    bed_value = bed_temp.get('value', 0)
    bed_status = bed_temp.get('status', 'NORMAL')
    
    if bed_status in ['WARNING', 'FAULT'] or not (105 <= bed_value <= 115):
        severity = 'CRITICAL' if bed_status == 'FAULT' else 'MEDIUM'
        alerts.append({
            'type': 'BED_TEMPERATURE_ANOMALY',
            'severity': severity,
            'message': f'Bed temperature {bed_status}: {bed_value:.1f}°C',
            'confidence': 0.88,
            'recommended_action': 'Check bed heater and thermistor. May cause adhesion issues.'
        })
    
    # Thermal anomalies - Chamber temperature
    chamber_temp = thermal.get('chamber_temperature', {})
    chamber_value = chamber_temp.get('value', 0)
    chamber_status = chamber_temp.get('status', 'NORMAL')
    
    if chamber_status in ['WARNING', 'FAULT']:
        alerts.append({
            'type': 'CHAMBER_TEMPERATURE_WARNING',
            'severity': 'LOW',
            'message': f'Chamber temperature {chamber_status}: {chamber_value:.1f}°C - {chamber_temp.get("message", "")}',
            'confidence': 0.75,
            'recommended_action': 'Check chamber ventilation and ambient temperature.'
        })
    
    # Mechanical anomalies - High vibration
    vibration_rms = mechanical.get('vibration_rms', {})
    vibration_value = vibration_rms.get('value', 0)
    vibration_exceeded = vibration_rms.get('threshold_exceeded', False)
    
    if vibration_exceeded or vibration_value > 0.05:
        alerts.append({
            'type': 'HIGH_VIBRATION',
            'severity': 'MEDIUM',
            'message': f'High vibration detected: {vibration_value:.3f}G RMS',
            'confidence': 0.85,
            'recommended_action': 'Check belt tension, bearing wear, and frame stability. May affect print quality.'
        })
    
    # Mechanical anomalies - High axis loads
    axis_load = mechanical.get('axis_load', {})
    x_load = axis_load.get('x_axis', 0)
    y_load = axis_load.get('y_axis', 0)
    z_load = axis_load.get('z_axis', 0)
    
    if x_load > 80 or y_load > 80 or z_load > 80:
        max_load = max(x_load, y_load, z_load)
        axis_name = 'X' if x_load == max_load else ('Y' if y_load == max_load else 'Z')
        alerts.append({
            'type': 'HIGH_AXIS_LOAD',
            'severity': 'MEDIUM',
            'message': f'High {axis_name}-axis load: {max_load:.1f}%',
            'confidence': 0.82,
            'recommended_action': f'Inspect {axis_name}-axis motor, belts, and linear bearings for binding or wear.'
        })
    
    # Extrusion anomalies - High extruder load
    extruder_torque = extrusion.get('extruder_torque', {})
    extruder_load_pct = extruder_torque.get('load_pct', 0)
    
    if extruder_load_pct > 85:
        alerts.append({
            'type': 'HIGH_EXTRUDER_LOAD',
            'severity': 'MEDIUM',
            'message': f'Extruder under high load: {extruder_load_pct}%',
            'confidence': 0.80,
            'recommended_action': 'Check for nozzle clog, filament quality issues, or incorrect temperature settings.'
        })
    
    # Maintenance alerts - Low filament
    maintenance = extrusion.get('maintenance_metrics', {})
    filament_remaining = maintenance.get('filament_remaining_meters', 1000)
    
    if filament_remaining < 50:
        severity = 'CRITICAL' if filament_remaining < 10 else 'LOW'
        alerts.append({
            'type': 'LOW_FILAMENT',
            'severity': severity,
            'message': f'Low filament remaining: {filament_remaining:.1f}m',
            'confidence': 0.95,
            'recommended_action': 'Replace filament spool soon to avoid mid-print runout.'
        })
    
    # Overall Equipment Effectiveness (OEE) check
    oee = status.get('overall_equipment_effectiveness', {})
    availability = oee.get('availability', 1.0)
    performance = oee.get('performance', 1.0)
    quality = oee.get('quality', 1.0)
    overall_oee = availability * performance * quality
    
    if overall_oee < 0.85:
        alerts.append({
            'type': 'LOW_OEE',
            'severity': 'MEDIUM',
            'message': f'Low OEE: {overall_oee:.1%} (A:{availability:.1%} P:{performance:.1%} Q:{quality:.1%})',
            'confidence': 0.78,
            'recommended_action': 'Review recent print failures and performance degradation causes.'
        })
    
    # System condition check
    system_condition = status.get('system_condition', {})
    condition_level = system_condition.get('level', 'NORMAL')
    
    if condition_level != 'NORMAL':
        severity_map = {'WARNING': 'MEDIUM', 'FAULT': 'CRITICAL', 'UNAVAILABLE': 'CRITICAL'}
        severity = severity_map.get(condition_level, 'LOW')
        
        alerts.append({
            'type': 'SYSTEM_CONDITION_FAULT',
            'severity': severity,
            'message': f'System condition: {condition_level} - {system_condition.get("description", "")}',
            'confidence': 1.0,
            'recommended_action': 'Review system diagnostics. Code: ' + system_condition.get('native_code', 'UNKNOWN')
        })
    
    # Store alerts in DynamoDB
    alerts_table = dynamodb.Table(ALERTS_TABLE)
    
    for alert in alerts:
        alert_id = f"A-{int(time.time())}-{str(uuid.uuid4())[:8]}"
        
        alert_record = {
            'alert_id': alert_id,
            'device_id': printer_id,
            'timestamp': int(time.time()),
            'type': alert['type'],
            'severity': alert['severity'],
            'message': alert['message'],
            'confidence': str(alert['confidence']),
            'recommended_action': alert['recommended_action'],
            'status': 'ACTIVE'
        }
        
        alerts_table.put_item(Item=alert_record)
        
        # Send SNS notification for critical alerts
        if alert['severity'] == 'CRITICAL':
            sns.publish(
                TopicArn=ALERT_TOPIC_ARN,
                Subject=f"🚨 CRITICAL ALERT - FDM Printer {printer_id}",
                Message=json.dumps(alert_record, indent=2)
            )
    
    return {
        'statusCode': 200,
        'body': json.dumps({
            'alerts_generated': len(alerts),
            'printer_id': printer_id
        })
    }
