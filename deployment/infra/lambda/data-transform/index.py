import json
import base64
from datetime import datetime

def lambda_handler(event, context):
    output = []
    
    for record in event['records']:
        try:
            payload = base64.b64decode(record['data']).decode('utf-8')
            data = json.loads(payload)
            
            # Extract nested FDM printer data structure
            thermal = data.get('thermal_and_environmental', {})
            mechanical = data.get('mechanical_and_motion_health', {})
            extrusion = data.get('extrusion_and_material_feed', {})
            status = data.get('status_and_operational_metrics', {})
            location = data.get('location', {})
            
            # Convert ISO timestamp to Unix timestamp
            timestamp_str = data.get('timestamp', '')
            try:
                timestamp = int(datetime.fromisoformat(timestamp_str.replace('Z', '+00:00')).timestamp())
            except:
                timestamp = 0
            
            # Transform to flattened Glue schema
            transformed = {
                'printer_id': data.get('printer_id', ''),
                'timestamp': timestamp,
                'device_type': 'FDM_PRINTER',
                'building_id': location.get('building_id', ''),
                'floor': location.get('floor', 0),
                'zone': location.get('zone', ''),
                
                # Thermal data
                'nozzle_temperature': thermal.get('nozzle_temperature', {}).get('value', 0.0),
                'nozzle_temp_status': thermal.get('nozzle_temperature', {}).get('status', ''),
                'bed_temperature': thermal.get('bed_temperature', {}).get('value', 0.0),
                'bed_temp_status': thermal.get('bed_temperature', {}).get('status', ''),
                'chamber_temperature': thermal.get('chamber_temperature', {}).get('value', 0.0),
                'chamber_temp_status': thermal.get('chamber_temperature', {}).get('status', ''),
                
                # Mechanical data
                'x_axis_load': mechanical.get('axis_load', {}).get('x_axis', 0.0),
                'y_axis_load': mechanical.get('axis_load', {}).get('y_axis', 0.0),
                'z_axis_load': mechanical.get('axis_load', {}).get('z_axis', 0.0),
                'vibration_rms': mechanical.get('vibration_rms', {}).get('value', 0.0),
                'vibration_threshold_exceeded': mechanical.get('vibration_rms', {}).get('threshold_exceeded', False),
                'position_x': mechanical.get('position_actual', {}).get('x', 0.0),
                'position_y': mechanical.get('position_actual', {}).get('y', 0.0),
                'position_z': mechanical.get('position_actual', {}).get('z', 0.0),
                
                # Extrusion data
                'extruder_velocity': extrusion.get('extruder_rotary_velocity', {}).get('value', 0.0),
                'extruder_torque': extrusion.get('extruder_torque', {}).get('value', 0.0),
                'extruder_load_pct': extrusion.get('extruder_torque', {}).get('load_pct', 0),
                'nozzle_accumulated_time': extrusion.get('maintenance_metrics', {}).get('nozzle_accumulated_time', 0.0),
                'filament_remaining_meters': extrusion.get('maintenance_metrics', {}).get('filament_remaining_meters', 0.0),
                'service_interval_hours': extrusion.get('maintenance_metrics', {}).get('service_interval_hours', 0),
                
                # Status and OEE data
                'execution_state': status.get('execution_state', ''),
                'controller_mode': status.get('controller_mode', ''),
                'system_condition_level': status.get('system_condition', {}).get('level', ''),
                'system_condition_code': status.get('system_condition', {}).get('native_code', ''),
                'system_condition_description': status.get('system_condition', {}).get('description', ''),
                'oee_availability': status.get('overall_equipment_effectiveness', {}).get('availability', 0.0),
                'oee_performance': status.get('overall_equipment_effectiveness', {}).get('performance', 0.0),
                'oee_quality': status.get('overall_equipment_effectiveness', {}).get('quality', 0.0),
                
                'firmware_version': data.get('firmware_version', '')
            }
            
            output.append({
                'recordId': record['recordId'],
                'result': 'Ok',
                'data': base64.b64encode(json.dumps(transformed).encode('utf-8')).decode('utf-8')
            })
        except Exception as e:
            print(f"Error processing record: {str(e)}")
            import traceback
            traceback.print_exc()
            output.append({
                'recordId': record['recordId'],
                'result': 'ProcessingFailed'
            })
    
    return {'records': output}
