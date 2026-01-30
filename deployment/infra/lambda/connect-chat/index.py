import json
import boto3
import os

connect = boto3.client('connect')
connect_participant = boto3.client('connectparticipant')

# CORS headers to include in all responses
CORS_HEADERS = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type,X-Amz-Date,Authorization,X-Api-Key,X-Amz-Security-Token',
    'Access-Control-Allow-Methods': 'POST,OPTIONS'
}

def lambda_handler(event, context):
    print(f"Event: {json.dumps(event)}")
    
    # Handle OPTIONS preflight request
    if event.get('httpMethod') == 'OPTIONS':
        return {
            'statusCode': 200,
            'headers': CORS_HEADERS,
            'body': json.dumps({'message': 'CORS preflight'})
        }
    
    try:
        body = json.loads(event.get('body', '{}'))
        device_id = body.get('deviceId', 'UNKNOWN')
        device_context = body.get('deviceContext', {})
        attributes = body.get('attributes', {})
        
        instance_id = os.environ.get('CONNECT_INSTANCE_ID', 'PLACEHOLDER')
        contact_flow_id = body.get('contactFlowId')
        
        # Log received device context for debugging
        print(f"Received device context: {json.dumps(device_context, indent=2)}")
        print(f"Received attributes: {json.dumps(attributes, indent=2)}")
        
        if not contact_flow_id:
            # No contact flow configured - return success with context data
            return {
                'statusCode': 200,
                'headers': CORS_HEADERS,
                'body': json.dumps({
                    'message': 'Chat Lambda called successfully',
                    'note': 'Configure contact flow ID in Amazon Connect to enable full chat',
                    'device_id': device_id,
                    'instance_id': instance_id,
                    'received_context': device_context,
                    'contact_attributes': attributes
                })
            }
        
        # Start chat contact with full device context
        response = connect.start_chat_contact(
            InstanceId=instance_id,
            ContactFlowId=contact_flow_id,
            Attributes=attributes,
            SupportedMessagingContentTypes=["text/plain", "text/markdown"],
            ParticipantDetails={
                'DisplayName': f'Customer - {device_id}'
            }
        )
        
        # Create participant connection using connectparticipant client
        participant_response = connect_participant.create_participant_connection(
            Type=['WEBSOCKET', 'CONNECTION_CREDENTIALS'],
            ParticipantToken=response['ParticipantToken']
        )
        
        # Send initial system message with device attributes
        try:
            connection_token = participant_response['ConnectionCredentials']['ConnectionToken']
            
            # Construct API endpoint from API Gateway ID and stage
            api_gateway_id = os.environ.get('API_GATEWAY_ID', 'unknown')
            api_stage = os.environ.get('API_STAGE', 'dev')
            region = os.environ.get('AWS_REGION', 'us-east-1')
            api_endpoint = f"https://{api_gateway_id}.execute-api.{region}.amazonaws.com/{api_stage}"
            
            # Construct markdown message
            markdown_content = f"""
```
================
T E L E M E T R Y - X
================
```

## **Device in Focus**: **{device_id}**

## **Current Status**:
```
{json.dumps(attributes, indent=2)}
```

## **Deep Dive Reports**:
View [latest Deep Dives]({api_endpoint}/device/{device_id}/deep-dive) for device **{device_id}**
"""
            
            # Log markdown content length for debugging
            print(markdown_content)
            
            # Send markdown message
            connect_participant.send_message(
                ConnectionToken=connection_token,
                ContentType='text/markdown',
                Content=markdown_content
            )
            
            print(f"Successfully sent device attributes for {device_id}")
        except Exception as msg_error:
            print(f"Warning - Could not send initial message - {str(msg_error)}")
        
        return {
            'statusCode': 200,
            'headers': CORS_HEADERS,
            'body': json.dumps({
                'contactId': response['ContactId'],
                'participantId': response['ParticipantId'],
                'participantToken': response['ParticipantToken'],
                'connectionCredentials': participant_response.get('ConnectionCredentials', {}),
                'device_context': device_context
            })
        }
        
    except Exception as e:
        print(f"Error: {str(e)}")
        import traceback
        traceback.print_exc()
        return {
            'statusCode': 500,
            'headers': CORS_HEADERS,
            'body': json.dumps({'error': str(e)})
        }
