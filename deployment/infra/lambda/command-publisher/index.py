import json
import os
import boto3
import time

iot_client = boto3.client('iot-data', region_name=os.environ['REGION'])

def lambda_handler(event, context):
    print(f"Event: {json.dumps(event)}")
    
    # Extract device ID from path
    # Path format: /device/{device_id}/command
    # Split gives: ['', 'device', 'FDM-PRNT-001', 'command']
    path = event.get('path', '')
    path_parts = path.split('/')
    
    print(f"Path: {path}")
    print(f"Path parts: {path_parts}")
    
    if len(path_parts) < 4:
        return {
            'statusCode': 400,
            'headers': {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            },
            'body': json.dumps({'error': 'Invalid path', 'path': path})
        }
    
    # Device ID is at index 2
    device_id = path_parts[2]
    
    # Parse body
    try:
        body = json.loads(event.get('body', '{}'))
        command = body.get('command', '')
        scenario = body.get('scenario', 'normal')
    except Exception as e:
        return {
            'statusCode': 400,
            'headers': {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            },
            'body': json.dumps({'error': 'Invalid JSON body'})
        }
    
    # Publish to IoT topic
    topic = f'device/{device_id}/commands'
    
    # For diagnostics commands, send ONLY the command field
    if command in ['start_diagnostics', 'stop_diagnostics']:
        payload = {
            'command': command
        }
    else:
        # For other commands, include scenario and timestamp
        payload = {
            'command': command,
            'scenario': scenario,
            'timestamp': int(time.time())
        }
    
    print(f"Publishing payload: {json.dumps(payload)}")
    
    try:
        iot_client.publish(
            topic=topic,
            qos=1,
            payload=json.dumps(payload)
        )
        
        return {
            'statusCode': 200,
            'headers': {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            },
            'body': json.dumps({
                'message': 'Command sent successfully',
                'device_id': device_id,
                'command': command,
                'payload': payload
            })
        }
    except Exception as e:
        print(f"Error publishing to IoT: {str(e)}")
        return {
            'statusCode': 500,
            'headers': {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            },
            'body': json.dumps({'error': str(e)})
        }
