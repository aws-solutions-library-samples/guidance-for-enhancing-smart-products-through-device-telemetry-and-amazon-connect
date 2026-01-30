import json
import os
import boto3
from boto3.dynamodb.conditions import Key

dynamodb = boto3.resource('dynamodb')

DEVICE_STATE_TABLE = os.environ['DEVICE_STATE_TABLE']
ALERTS_TABLE = os.environ['ALERTS_TABLE']

def lambda_handler(event, context):
    # Get device_id from contact attributes
    device_id = event.get('Details', {}).get('Parameters', {}).get('DeviceId', '')
    
    if not device_id:
        return {'error': 'No device ID provided'}
    
    # Get current state
    state_table = dynamodb.Table(DEVICE_STATE_TABLE)
    state_response = state_table.get_item(Key={'device_id': device_id})
    device_state = state_response.get('Item', {})
    
    # Get active alerts
    alerts_table = dynamodb.Table(ALERTS_TABLE)
    alerts_response = alerts_table.query(
        IndexName='device-index',
        KeyConditionExpression=Key('device_id').eq(device_id),
        ScanIndexForward=False,
        Limit=10
    )
    active_alerts = [a for a in alerts_response.get('Items', []) if a.get('status') == 'ACTIVE']
    
    # Build context
    context_data = {
        'DeviceId': device_id,
        'CurrentStatus': device_state.get('operational_state', 'UNKNOWN'),
        'CurrentTemp': str(device_state.get('metrics', {}).get('temperature', 0)),
        'SetPoint': str(device_state.get('set_point', 72)),
        'AlertCount': str(len(active_alerts)),
        'LastUpdate': str(device_state.get('last_update', 0)),
        'BuildingId': device_state.get('building_id', ''),
        'Location': f"{device_state.get('building_id', '')}, Floor {device_state.get('floor', 0)}"
    }
    
    # Add troubleshooting suggestions
    if active_alerts:
        top_alert = active_alerts[0]
        context_data['TopIssue'] = top_alert.get('type', '')
        context_data['RecommendedAction'] = top_alert.get('recommended_action', '')
    
    return context_data
