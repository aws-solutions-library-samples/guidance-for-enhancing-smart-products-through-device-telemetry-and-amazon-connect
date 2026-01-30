import json
import os
import boto3
from boto3.dynamodb.conditions import Key

dynamodb = boto3.resource('dynamodb')
athena = boto3.client('athena')

DEVICE_STATE_TABLE = os.environ['DEVICE_STATE_TABLE']
ALERTS_TABLE = os.environ['ALERTS_TABLE']

def lambda_handler(event, context):
    print(f"Event: {json.dumps(event)}")
    
    path = event.get('path', '')
    method = event.get('httpMethod', 'GET')
    
    # Path is /device/{device_id}/status or /device/{device_id}/alerts
    # Split gives: ['', 'device', 'FDM-PRNT-001', 'status']
    # So device_id is at index 2
    if '/device/' in path and '/status' in path:
        device_id = path.split('/')[2]
        return get_device_status(device_id)
    elif '/device/' in path and '/alerts' in path:
        device_id = path.split('/')[2]
        return get_device_alerts(device_id)
    elif '/devices' in path:
        return list_all_devices()
    else:
        return {
            'statusCode': 404,
            'headers': {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            },
            'body': json.dumps({'error': 'Not found', 'path': path})
        }

def get_device_status(device_id):
    table = dynamodb.Table(DEVICE_STATE_TABLE)
    response = table.get_item(Key={'device_id': device_id})
    
    if 'Item' in response:
        return {
            'statusCode': 200,
            'headers': {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Headers': 'Content-Type,X-Amz-Date,Authorization,X-Api-Key,X-Amz-Security-Token',
                'Access-Control-Allow-Methods': 'GET,OPTIONS'
            },
            'body': json.dumps(response['Item'], default=str)
        }
    else:
        return {
            'statusCode': 404,
            'headers': {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            },
            'body': json.dumps({'error': 'Device not found'})
        }

def get_device_alerts(device_id):
    table = dynamodb.Table(ALERTS_TABLE)
    response = table.query(
        IndexName='device-index',
        KeyConditionExpression=Key('device_id').eq(device_id),
        ScanIndexForward=False,
        Limit=20
    )
    
    return {
        'statusCode': 200,
        'headers': {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': 'Content-Type,X-Amz-Date,Authorization,X-Api-Key,X-Amz-Security-Token',
            'Access-Control-Allow-Methods': 'GET,OPTIONS'
        },
        'body': json.dumps(response.get('Items', []), default=str)
    }

def list_all_devices():
    table = dynamodb.Table(DEVICE_STATE_TABLE)
    response = table.scan()
    
    return {
        'statusCode': 200,
        'headers': {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': 'Content-Type,X-Amz-Date,Authorization,X-Api-Key,X-Amz-Security-Token',
            'Access-Control-Allow-Methods': 'GET,OPTIONS'
        },
        'body': json.dumps(response.get('Items', []), default=str)
    }
