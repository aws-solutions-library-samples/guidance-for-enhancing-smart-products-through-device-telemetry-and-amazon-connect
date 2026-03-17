import json
import os
import boto3
import time
import uuid
from datetime import datetime, timedelta
from boto3.dynamodb.conditions import Key

dynamodb = boto3.resource('dynamodb')
s3_client = boto3.client('s3')
athena_client = boto3.client('athena')

DEVICE_STATE_TABLE = os.environ['DEVICE_STATE_TABLE']
DIAGNOSTICS_TABLE = os.environ['DIAGNOSTICS_TABLE']
DEEP_DIVES_TABLE = os.environ['DEEP_DIVES_TABLE']
ALERTS_TABLE = os.environ.get('ALERTS_TABLE', '')
TELEMETRY_BUCKET = os.environ['TELEMETRY_BUCKET']
ATHENA_DATABASE = os.environ['ATHENA_DATABASE']
ATHENA_OUTPUT_BUCKET = os.environ['ATHENA_OUTPUT_BUCKET']

def lambda_handler(event, context):
    print(f"Event: {json.dumps(event)}")
    
    path = event.get('path', '')
    method = event.get('httpMethod', 'GET')
    
    # Extract device_id from path
    path_parts = path.split('/')
    if len(path_parts) < 4:
        return error_response(400, 'Invalid path')
    
    device_id = path_parts[2]
    endpoint = path_parts[3]
    
    try:
        if endpoint == 'diagnostics' and method == 'GET':
            return get_latest_diagnostics(device_id)
        elif endpoint == 'deep-dive' and method == 'POST':
            return generate_deep_dive_report(device_id)
        elif endpoint == 'deep-dive' and method == 'GET':
            return list_deep_dive_reports(device_id)
        else:
            return error_response(404, 'Not found')
    except Exception as e:
        print(f"Error: {str(e)}")
        import traceback
        traceback.print_exc()
        return error_response(500, str(e))

def get_latest_diagnostics(device_id):
    """Get latest 10 diagnostics records for UI visualization"""
    diagnostics_table = dynamodb.Table(DIAGNOSTICS_TABLE)
    
    response = diagnostics_table.query(
        KeyConditionExpression=Key('device_id').eq(device_id),
        ScanIndexForward=False,
        Limit=10
    )
    
    items = response.get('Items', [])
    items_json = json.loads(json.dumps(items, default=decimal_default))
    
    return {
        'statusCode': 200,
        'headers': cors_headers(),
        'body': json.dumps(items_json)
    }

def generate_deep_dive_report(device_id):
    """Generate comprehensive HTML report with Plotly visualizations"""
    print(f"Generating deep dive report for {device_id}")
    
    # 1. Get current device state
    device_state = get_device_state(device_id)
    
    # 2. Get last 600 diagnostics messages
    diagnostics = get_diagnostics_data(device_id, limit=600)
    
    # 3. Query telemetry from Athena
    telemetry = query_telemetry_athena(device_id, days=3)
    
    # 4. Query alarm events from DynamoDB
    alarms = get_alarm_events(device_id)
    
    # 5. Generate HTML report with Plotly
    html_content = generate_html_report(device_id, device_state, diagnostics, telemetry, alarms)
    
    # 6. Upload to S3
    report_id = str(uuid.uuid4())
    s3_key = f'deep-dives/{device_id}/{report_id}.html'
    
    s3_client.put_object(
        Bucket=TELEMETRY_BUCKET,
        Key=s3_key,
        Body=html_content.encode('utf-8'),
        ContentType='text/html',
        Metadata={
            'device_id': device_id,
            'report_id': report_id,
            'generated_at': datetime.utcnow().isoformat()
        }
    )
    
    # 7. Generate presigned URL (7 days)
    presigned_url = s3_client.generate_presigned_url(
        'get_object',
        Params={'Bucket': TELEMETRY_BUCKET, 'Key': s3_key},
        ExpiresIn=604800
    )
    
    # 8. Store metadata in deep dives table
    deep_dives_table = dynamodb.Table(DEEP_DIVES_TABLE)
    created_timestamp = int(time.time())
    expiration_timestamp = created_timestamp + 604800
    
    deep_dives_table.put_item(Item={
        'report_id': report_id,
        'device_id': device_id,
        'created_timestamp': created_timestamp,
        'presigned_url': presigned_url,
        'expiration_timestamp': expiration_timestamp,
        's3_bucket': TELEMETRY_BUCKET,
        's3_key': s3_key,
        'report_type': 'DEEP_DIVE',
        'diagnostics_count': len(diagnostics),
        'telemetry_count': len(telemetry),
        'alarm_count': len(alarms)
    })
    
    return {
        'statusCode': 200,
        'headers': cors_headers(),
        'body': json.dumps({
            'report_id': report_id,
            'device_id': device_id,
            'presigned_url': presigned_url,
            'expires_at': datetime.fromtimestamp(expiration_timestamp).isoformat() + 'Z',
            'diagnostics_count': len(diagnostics),
            'telemetry_count': len(telemetry),
            'alarm_count': len(alarms)
        })
    }

def list_deep_dive_reports(device_id):
    """List all deep dive reports for a device"""
    deep_dives_table = dynamodb.Table(DEEP_DIVES_TABLE)
    
    response = deep_dives_table.query(
        IndexName='device-index',
        KeyConditionExpression=Key('device_id').eq(device_id),
        ScanIndexForward=False,
        Limit=20
    )
    
    items = response.get('Items', [])
    items_json = json.loads(json.dumps(items, default=decimal_default))
    
    return {
        'statusCode': 200,
        'headers': cors_headers(),
        'body': json.dumps(items_json)
    }

def get_device_state(device_id):
    """Get current device state from DynamoDB"""
    state_table = dynamodb.Table(DEVICE_STATE_TABLE)
    response = state_table.get_item(Key={'device_id': device_id})
    return response.get('Item', {})

def get_diagnostics_data(device_id, limit=2000):
    """Get last N diagnostics messages from DynamoDB"""
    diagnostics_table = dynamodb.Table(DIAGNOSTICS_TABLE)
    
    response = diagnostics_table.query(
        KeyConditionExpression=Key('device_id').eq(device_id),
        ScanIndexForward=False,
        Limit=limit
    )
    
    return response.get('Items', [])

def get_alarm_events(device_id):
    """Get alarm events for device from DynamoDB"""
    if not ALERTS_TABLE:
        print("ALERTS_TABLE not configured, skipping alarm query")
        return []
    
    try:
        alerts_table = dynamodb.Table(ALERTS_TABLE)
        response = alerts_table.query(
            IndexName='device-index',
            KeyConditionExpression=Key('device_id').eq(device_id),
            ScanIndexForward=False,
            Limit=100
        )
        return response.get('Items', [])
    except Exception as e:
        print(f"Error querying alarms: {str(e)}")
        return []

def query_telemetry_athena(device_id, days=3):
    """Query telemetry data from S3 using Athena"""
    
    # First, repair table partitions
    repair_query = f'MSCK REPAIR TABLE `telemetry_data`;'
    
    print(f"Running partition repair: {repair_query}")
    repair_response = athena_client.start_query_execution(
        QueryString=repair_query,
        QueryExecutionContext={'Database': ATHENA_DATABASE},
        ResultConfiguration={
            'OutputLocation': f's3://{ATHENA_OUTPUT_BUCKET}/diagnostics-queries/'
        }
    )
    
    repair_query_id = repair_response['QueryExecutionId']
    
    # Wait for repair to complete
    max_wait = 30
    wait_interval = 5
    elapsed = 0
    
    while elapsed < max_wait:
        status_response = athena_client.get_query_execution(QueryExecutionId=repair_query_id)
        status = status_response['QueryExecution']['Status']['State']
        
        if status == 'SUCCEEDED':
            break
        elif status in ['FAILED', 'CANCELLED']:
            print(f"Warning: Partition repair {status}")
            break
        
        time.sleep(wait_interval) # nosemgrep: arbitrary-sleep
        elapsed += wait_interval
    
    # Query telemetry data
    query = f"""
    SELECT 
        printer_id, FROM_UNIXTIME(timestamp) as event_time, timestamp,
        nozzle_temperature, bed_temperature, chamber_temperature,
        nozzle_temp_status, bed_temp_status, chamber_temp_status,
        vibration_rms, vibration_threshold_exceeded,
        x_axis_load, y_axis_load, z_axis_load,
        extruder_velocity, extruder_torque, extruder_load_pct,
        execution_state, system_condition_level,
        system_condition_code, system_condition_description,
        oee_availability, oee_performance, oee_quality,
        building_id, floor, zone
    FROM "{ATHENA_DATABASE}"."telemetry_data"
    WHERE printer_id = '{device_id}'
    ORDER BY timestamp DESC
    LIMIT 5000
    """
    
    response = athena_client.start_query_execution(
        QueryString=query,
        QueryExecutionContext={'Database': ATHENA_DATABASE},
        ResultConfiguration={
            'OutputLocation': f's3://{ATHENA_OUTPUT_BUCKET}/diagnostics-queries/'
        }
    )
    
    query_execution_id = response['QueryExecutionId']
    
    # Wait for query completion
    max_wait = 60
    elapsed = 0
    
    while elapsed < max_wait:
        status_response = athena_client.get_query_execution(QueryExecutionId=query_execution_id)
        status = status_response['QueryExecution']['Status']['State']
        
        if status == 'SUCCEEDED':
            break
        elif status in ['FAILED', 'CANCELLED']:
            error_msg = status_response['QueryExecution']['Status'].get('StateChangeReason', 'Unknown error')
            raise Exception(f"Athena query {status}: {error_msg}")
        
        time.sleep(wait_interval) # nosemgrep: arbitrary-sleep
        elapsed += wait_interval
    
    if elapsed >= max_wait:
        raise Exception("Athena query timeout")
    
    # Get results
    results = []
    paginator = athena_client.get_paginator('get_query_results')
    
    for page in paginator.paginate(QueryExecutionId=query_execution_id):
        rows = page['ResultSet']['Rows']
        
        if not results:
            rows = rows[1:]  # Skip header
        
        for row in rows:
            data = [col.get('VarCharValue', '') for col in row['Data']]
            if len(data) >= 24:
                results.append({
                    'printer_id': data[0],
                    'event_time': data[1],
                    'timestamp': int(data[2]) if data[2] else 0,
                    'nozzle_temperature': float(data[3]) if data[3] else 0,
                    'bed_temperature': float(data[4]) if data[4] else 0,
                    'chamber_temperature': float(data[5]) if data[5] else 0,
                    'nozzle_temp_status': data[6],
                    'bed_temp_status': data[7],
                    'chamber_temp_status': data[8],
                    'vibration_rms': float(data[9]) if data[9] else 0,
                    'vibration_threshold_exceeded': data[10] == 'true',
                    'x_axis_load': float(data[11]) if data[11] else 0,
                    'y_axis_load': float(data[12]) if data[12] else 0,
                    'z_axis_load': float(data[13]) if data[13] else 0,
                    'extruder_velocity': float(data[14]) if data[14] else 0,
                    'extruder_torque': float(data[15]) if data[15] else 0,
                    'extruder_load_pct': int(data[16]) if data[16] else 0,
                    'execution_state': data[17],
                    'system_condition_level': data[18],
                    'system_condition_code': data[19],
                    'system_condition_description': data[20],
                    'oee_availability': float(data[21]) if data[21] else 0,
                    'oee_performance': float(data[22]) if data[22] else 0,
                    'oee_quality': float(data[23]) if data[23] else 0
                })
    
    print(f"Retrieved {len(results)} telemetry records from Athena")
    return results

def generate_html_report(device_id, device_state, diagnostics, telemetry, alarms):
    """Generate comprehensive statistical analysis report"""
    
    report_time = datetime.utcnow().strftime('%Y-%m-%d %H:%M:%S UTC')
    
    # Create all Plotly charts
    plotly_charts = create_comprehensive_charts(diagnostics, telemetry, alarms)
    
    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Deep Dive Report - {device_id}</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <script src="https://cdn.plot.ly/plotly-2.27.0.min.js"></script>
</head>
<body class="bg-gray-50 p-6">
    <div class="max-w-7xl mx-auto space-y-6">
        <!-- Professional Header -->
        <div class="bg-white rounded-lg shadow-sm border border-gray-200 p-8">
            <div class="border-b border-gray-200 pb-4 mb-6">
                <h1 class="text-3xl font-bold text-gray-900">Deep Dive Diagnostic Report</h1>
                <p class="text-sm text-gray-500 mt-2">Comprehensive Statistical Analysis</p>
            </div>
            <div class="grid grid-cols-2 md:grid-cols-4 gap-6">
                <div>
                    <div class="text-xs font-medium text-gray-500 uppercase tracking-wide">Device ID</div>
                    <div class="text-lg font-semibold text-gray-900 mt-1">{device_id}</div>
                </div>
                <div>
                    <div class="text-xs font-medium text-gray-500 uppercase tracking-wide">Generated</div>
                    <div class="text-lg font-semibold text-gray-900 mt-1">{report_time}</div>
                </div>
                <div>
                    <div class="text-xs font-medium text-gray-500 uppercase tracking-wide">Telemetry Records</div>
                    <div class="text-lg font-semibold text-gray-900 mt-1">{len(telemetry):,}</div>
                </div>
                <div>
                    <div class="text-xs font-medium text-gray-500 uppercase tracking-wide">Diagnostics Records</div>
                    <div class="text-lg font-semibold text-gray-900 mt-1">{len(diagnostics):,}</div>
                </div>
            </div>
        </div>

        <!-- Table of Contents -->
        <div class="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
            <h2 class="text-2xl font-bold text-gray-900 mb-4">Table of Contents</h2>
            <div class="grid md:grid-cols-2 gap-3">
                <a href="#distribution-analysis" class="block p-3 rounded-lg border border-gray-200 hover:border-blue-500 hover:bg-blue-50 transition-colors">
                    <div class="font-semibold text-gray-900">1. Distribution Analysis</div>
                    <div class="text-sm text-gray-600">Box plots and violin plots showing data distributions</div>
                </a>
                <a href="#frequency-analysis" class="block p-3 rounded-lg border border-gray-200 hover:border-blue-500 hover:bg-blue-50 transition-colors">
                    <div class="font-semibold text-gray-900">2. Frequency Analysis</div>
                    <div class="text-sm text-gray-600">Histograms showing frequency distributions</div>
                </a>
                <a href="#correlation-analysis" class="block p-3 rounded-lg border border-gray-200 hover:border-blue-500 hover:bg-blue-50 transition-colors">
                    <div class="font-semibold text-gray-900">3. Correlation Analysis</div>
                    <div class="text-sm text-gray-600">Scatter plots analyzing metric correlations</div>
                </a>
                <a href="#time-series-analysis" class="block p-3 rounded-lg border border-gray-200 hover:border-blue-500 hover:bg-blue-50 transition-colors">
                    <div class="font-semibold text-gray-900">4. Time Series Analysis</div>
                    <div class="text-sm text-gray-600">Trends over time with alarm annotations</div>
                </a>
                <a href="#correlation-matrix" class="block p-3 rounded-lg border border-gray-200 hover:border-blue-500 hover:bg-blue-50 transition-colors">
                    <div class="font-semibold text-gray-900">5. Correlation Matrix</div>
                    <div class="text-sm text-gray-600">Heatmap showing metric relationships</div>
                </a>
                <a href="#alarm-timeline" class="block p-3 rounded-lg border border-gray-200 hover:border-blue-500 hover:bg-blue-50 transition-colors">
                    <div class="font-semibold text-gray-900">6. Alarm Timeline Analysis</div>
                    <div class="text-sm text-gray-600">Alarm events mapped to OEE values</div>
                </a>
                <a href="#diagnostics-analysis" class="block p-3 rounded-lg border border-gray-200 hover:border-blue-500 hover:bg-blue-50 transition-colors">
                    <div class="font-semibold text-gray-900">7. Diagnostics Analysis</div>
                    <div class="text-sm text-gray-600">Multi-axis charts of MCU, motors, power, and system health</div>
                </a>
                <a href="#alarm-events" class="block p-3 rounded-lg border border-gray-200 hover:border-blue-500 hover:bg-blue-50 transition-colors">
                    <div class="font-semibold text-gray-900">8. Alarm Events</div>
                    <div class="text-sm text-gray-600">Detailed list of all alarm events</div>
                </a>
            </div>
        </div>

        <!-- Charts -->
        {plotly_charts}

        <!-- Alarm Events -->
        {generate_alarms_section(alarms)}
    </div>
</body>
</html>"""
    
    return html

def generate_alarms_section(alarms):
    """Generate alarm events section without icons"""
    if not alarms:
        return ''
    
    sorted_alarms = sorted(alarms, key=lambda x: x.get('timestamp', 0), reverse=True)
    
    html = '<div id="alarm-events" class="bg-white rounded-lg shadow-sm border border-gray-200 p-6">'
    html += '<h2 class="text-2xl font-bold text-gray-900 mb-4">Alarm Events</h2>'
    html += '<div class="space-y-3">'
    
    for alarm in sorted_alarms[:20]:
        ts = int(alarm.get('timestamp', 0))
        if ts > 10000000000:
            ts = ts / 1000
        timestamp_str = datetime.fromtimestamp(ts).strftime('%Y-%m-%d %H:%M:%S') if ts > 0 else 'N/A'
        
        severity = alarm.get('severity', 'UNKNOWN')
        severity_colors = {
            'CRITICAL': 'bg-red-50 border-red-200 text-red-900',
            'MEDIUM': 'bg-yellow-50 border-yellow-200 text-yellow-900',
            'LOW': 'bg-blue-50 border-blue-200 text-blue-900'
        }
        severity_class = severity_colors.get(severity, 'bg-gray-50 border-gray-200 text-gray-900')
        
        html += f"""
        <div class="border rounded-lg p-4 {severity_class}">
            <div class="flex items-start justify-between">
                <div class="flex-1">
                    <div class="flex items-center gap-2 mb-2">
                        <span class="px-2 py-1 rounded text-xs font-medium bg-white bg-opacity-70">{severity}</span>
                        <span class="font-semibold">{alarm.get('type', 'UNKNOWN')}</span>
                    </div>
                    <p class="text-sm mb-2">{alarm.get('message', 'No message')}</p>
                    <p class="text-xs opacity-75">{timestamp_str}</p>
                </div>
            </div>
        </div>
        """
    
    html += '</div></div>'
    return html

def create_comprehensive_charts(diagnostics, telemetry, alarms):
    """Create comprehensive statistical analysis charts"""
    charts_html = ''
    
    # Sort data
    telemetry_sorted = sorted(telemetry, key=lambda x: x.get('timestamp', 0))
    diagnostics_sorted = sorted(diagnostics, key=lambda x: x.get('timestamp', 0))
    
    # Prepare alarm markers for time-series charts
    alarm_shapes = []
    if alarms:
        for alarm in alarms:
            ts = int(alarm.get('timestamp', 0))
            if ts > 10000000000:
                ts = ts / 1000
            if ts > 0:
                alarm_time = datetime.fromtimestamp(ts).isoformat()
                alarm_shapes.append({
                    'type': 'line',
                    'x0': alarm_time,
                    'x1': alarm_time,
                    'y0': 0,
                    'y1': 1,
                    'yref': 'paper',
                    'line': {'color': 'rgba(239, 68, 68, 0.5)', 'width': 2, 'dash': 'dash'}
                })
    
    charts_html += '<div class="bg-white rounded-lg shadow-sm border border-gray-200 p-6 mb-6">'
    charts_html += '<h2 class="text-2xl font-bold text-gray-900 mb-6">Statistical Analysis</h2>'
    
    # SECTION 1: DISTRIBUTION ANALYSIS - BOX PLOTS
    if telemetry_sorted:
        charts_html += '<h3 id="distribution-analysis" class="text-xl font-semibold text-gray-800 mb-4 mt-8">Distribution Analysis</h3>'
        
        # Box Plot: Temperature Distributions
        nozzle_temps = [t.get('nozzle_temperature', 0) for t in telemetry_sorted if t.get('nozzle_temperature', 0) > 0]
        bed_temps = [t.get('bed_temperature', 0) for t in telemetry_sorted if t.get('bed_temperature', 0) > 0]
        chamber_temps = [t.get('chamber_temperature', 0) for t in telemetry_sorted if t.get('chamber_temperature', 0) > 0]
        
        fig_data = {
            'data': [
                {'y': nozzle_temps, 'type': 'box', 'name': 'Nozzle', 'marker': {'color': '#ef4444'}},
                {'y': bed_temps, 'type': 'box', 'name': 'Bed', 'marker': {'color': '#f97316'}},
                {'y': chamber_temps, 'type': 'box', 'name': 'Chamber', 'marker': {'color': '#eab308'}}
            ],
            'layout': {
                'title': 'Temperature Distribution (Box Plot)',
                'yaxis': {'title': 'Temperature (°C)'},
                'showlegend': True,
                'height': 400
            }
        }
        
        charts_html += f'<div id="box-temp" class="mb-8"></div><script>Plotly.newPlot("box-temp", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
        
        # Box Plot: Mechanical Loads
        x_loads = [t.get('x_axis_load', 0) for t in telemetry_sorted if t.get('x_axis_load', 0) > 0]
        y_loads = [t.get('y_axis_load', 0) for t in telemetry_sorted if t.get('y_axis_load', 0) > 0]
        z_loads = [t.get('z_axis_load', 0) for t in telemetry_sorted if t.get('z_axis_load', 0) > 0]
        
        fig_data = {
            'data': [
                {'y': x_loads, 'type': 'box', 'name': 'X-Axis', 'marker': {'color': '#ef4444'}},
                {'y': y_loads, 'type': 'box', 'name': 'Y-Axis', 'marker': {'color': '#3b82f6'}},
                {'y': z_loads, 'type': 'box', 'name': 'Z-Axis', 'marker': {'color': '#10b981'}}
            ],
            'layout': {
                'title': 'Axis Load Distribution (Box Plot)',
                'yaxis': {'title': 'Load (%)'},
                'showlegend': True,
                'height': 400
            }
        }
        
        charts_html += f'<div id="box-loads" class="mb-8"></div><script>Plotly.newPlot("box-loads", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
        
        # Box Plot: Vibration
        vibrations = [t.get('vibration_rms', 0) for t in telemetry_sorted if t.get('vibration_rms', 0) > 0]
        
        fig_data = {
            'data': [
                {'y': vibrations, 'type': 'box', 'name': 'Vibration RMS', 'marker': {'color': '#8b5cf6'}}
            ],
            'layout': {
                'title': 'Vibration Distribution (Box Plot)',
                'yaxis': {'title': 'Vibration (G RMS)'},
                'showlegend': False,
                'height': 400
            }
        }
        
        charts_html += f'<div id="box-vib" class="mb-8"></div><script>Plotly.newPlot("box-vib", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
        
        # Violin Plot: OEE Components
        availability = [t.get('oee_availability', 0) * 100 for t in telemetry_sorted if t.get('oee_availability', 0) > 0]
        performance = [t.get('oee_performance', 0) * 100 for t in telemetry_sorted if t.get('oee_performance', 0) > 0]
        quality = [t.get('oee_quality', 0) * 100 for t in telemetry_sorted if t.get('oee_quality', 0) > 0]
        
        fig_data = {
            'data': [
                {'y': availability, 'type': 'violin', 'name': 'Availability', 'box': {'visible': True}, 'meanline': {'visible': True}, 'marker': {'color': '#3b82f6'}},
                {'y': performance, 'type': 'violin', 'name': 'Performance', 'box': {'visible': True}, 'meanline': {'visible': True}, 'marker': {'color': '#f59e0b'}},
                {'y': quality, 'type': 'violin', 'name': 'Quality', 'box': {'visible': True}, 'meanline': {'visible': True}, 'marker': {'color': '#ec4899'}}
            ],
            'layout': {
                'title': 'OEE Components Distribution (Violin Plot)',
                'yaxis': {'title': 'Percentage (%)'},
                'showlegend': True,
                'height': 400
            }
        }
        
        charts_html += f'<div id="violin-oee" class="mb-8"></div><script>Plotly.newPlot("violin-oee", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
    
    # SECTION 2: FREQUENCY ANALYSIS - HISTOGRAMS
    if telemetry_sorted:
        charts_html += '<h3 id="frequency-analysis" class="text-xl font-semibold text-gray-800 mb-4 mt-8">Frequency Analysis</h3>'
        
        # Histogram: Temperature Distribution
        nozzle_temps = [t.get('nozzle_temperature', 0) for t in telemetry_sorted if t.get('nozzle_temperature', 0) > 0]
        
        fig_data = {
            'data': [
                {'x': nozzle_temps, 'type': 'histogram', 'name': 'Nozzle Temperature', 'marker': {'color': '#ef4444'}, 'opacity': 0.7, 'nbinsx': 30}
            ],
            'layout': {
                'title': 'Nozzle Temperature Frequency Distribution (Histogram)',
                'xaxis': {'title': 'Temperature (°C)'},
                'yaxis': {'title': 'Frequency'},
                'showlegend': False,
                'height': 400
            }
        }
        
        charts_html += f'<div id="hist-temp" class="mb-8"></div><script>Plotly.newPlot("hist-temp", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
        
        # Histogram: Vibration Distribution
        vibrations = [t.get('vibration_rms', 0) for t in telemetry_sorted if t.get('vibration_rms', 0) > 0]
        
        fig_data = {
            'data': [
                {'x': vibrations, 'type': 'histogram', 'name': 'Vibration RMS', 'marker': {'color': '#8b5cf6'}, 'opacity': 0.7, 'nbinsx': 30}
            ],
            'layout': {
                'title': 'Vibration Frequency Distribution (Histogram)',
                'xaxis': {'title': 'Vibration (G RMS)'},
                'yaxis': {'title': 'Frequency'},
                'showlegend': False,
                'height': 400
            }
        }
        
        charts_html += f'<div id="hist-vib" class="mb-8"></div><script>Plotly.newPlot("hist-vib", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
        
        # Histogram: Load Distribution
        x_loads = [t.get('x_axis_load', 0) for t in telemetry_sorted if t.get('x_axis_load', 0) > 0]
        
        fig_data = {
            'data': [
                {'x': x_loads, 'type': 'histogram', 'name': 'X-Axis Load', 'marker': {'color': '#ef4444'}, 'opacity': 0.7, 'nbinsx': 30}
            ],
            'layout': {
                'title': 'X-Axis Load Frequency Distribution (Histogram)',
                'xaxis': {'title': 'Load (%)'},
                'yaxis': {'title': 'Frequency'},
                'showlegend': False,
                'height': 400
            }
        }
        
        charts_html += f'<div id="hist-load" class="mb-8"></div><script>Plotly.newPlot("hist-load", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
    
    # SECTION 3: CORRELATION ANALYSIS - SCATTER PLOTS
    if telemetry_sorted:
        charts_html += '<h3 id="correlation-analysis" class="text-xl font-semibold text-gray-800 mb-4 mt-8">Correlation Analysis</h3>'
        
        # Scatter: Temperature vs Vibration
        temps = [t.get('nozzle_temperature', 0) for t in telemetry_sorted if t.get('nozzle_temperature', 0) > 0]
        vibs = [t.get('vibration_rms', 0) for t in telemetry_sorted if t.get('nozzle_temperature', 0) > 0]
        
        fig_data = {
            'data': [
                {'x': temps, 'y': vibs, 'type': 'scatter', 'mode': 'markers', 'name': 'Temp vs Vibration', 
                 'marker': {'color': '#8b5cf6', 'size': 6, 'opacity': 0.6}}
            ],
            'layout': {
                'title': 'Temperature vs Vibration Correlation (Scatter Plot)',
                'xaxis': {'title': 'Nozzle Temperature (°C)'},
                'yaxis': {'title': 'Vibration (G RMS)'},
                'showlegend': False,
                'height': 400
            }
        }
        
        charts_html += f'<div id="scatter-temp-vib" class="mb-8"></div><script>Plotly.newPlot("scatter-temp-vib", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
        
        # Scatter: X-Load vs Y-Load
        x_loads = [t.get('x_axis_load', 0) for t in telemetry_sorted if t.get('x_axis_load', 0) > 0]
        y_loads = [t.get('y_axis_load', 0) for t in telemetry_sorted if t.get('x_axis_load', 0) > 0]
        
        fig_data = {
            'data': [
                {'x': x_loads, 'y': y_loads, 'type': 'scatter', 'mode': 'markers', 'name': 'X vs Y Load',
                 'marker': {'color': '#3b82f6', 'size': 6, 'opacity': 0.6}}
            ],
            'layout': {
                'title': 'X-Axis vs Y-Axis Load Correlation (Scatter Plot)',
                'xaxis': {'title': 'X-Axis Load (%)'},
                'yaxis': {'title': 'Y-Axis Load (%)'},
                'showlegend': False,
                'height': 400
            }
        }
        
        charts_html += f'<div id="scatter-xy-load" class="mb-8"></div><script>Plotly.newPlot("scatter-xy-load", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
        
        # Scatter: OEE vs System Condition (color-coded by condition level)
        oee_vals = [(t.get('oee_availability', 0) * t.get('oee_performance', 0) * t.get('oee_quality', 0)) * 100 
                    for t in telemetry_sorted if t.get('oee_availability', 0) > 0]
        condition_numeric = []
        colors = []
        for t in telemetry_sorted:
            if t.get('oee_availability', 0) > 0:
                level = t.get('system_condition_level', 'NORMAL')
                if level == 'FAULT':
                    condition_numeric.append(3)
                    colors.append('#ef4444')
                elif level == 'WARNING':
                    condition_numeric.append(2)
                    colors.append('#f59e0b')
                else:
                    condition_numeric.append(1)
                    colors.append('#10b981')
        
        fig_data = {
            'data': [
                {'x': oee_vals, 'y': condition_numeric, 'type': 'scatter', 'mode': 'markers',
                 'marker': {'color': colors, 'size': 8, 'opacity': 0.6}}
            ],
            'layout': {
                'title': 'OEE vs System Condition (Scatter Plot)',
                'xaxis': {'title': 'Total OEE (%)'},
                'yaxis': {'title': 'Condition Level', 'ticktext': ['Normal', 'Warning', 'Fault'], 'tickvals': [1, 2, 3]},
                'showlegend': False,
                'height': 400
            }
        }
        
        charts_html += f'<div id="scatter-oee-cond" class="mb-8"></div><script>Plotly.newPlot("scatter-oee-cond", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
    
    # Scatter: MCU Temp vs CPU Usage (from diagnostics)
    if diagnostics_sorted:
        mcu_temps = []
        cpu_usages = []
        for diag in diagnostics_sorted:
            mcu_t = diag.get('mcu_core_temp_celsius', 0)
            cpu_u = diag.get('mcu_cpu_usage_percent', 0)
            if mcu_t > 0 and cpu_u > 0:
                mcu_temps.append(float(mcu_t))
                cpu_usages.append(float(cpu_u))
        
        if mcu_temps:
            fig_data = {
                'data': [
                    {'x': mcu_temps, 'y': cpu_usages, 'type': 'scatter', 'mode': 'markers',
                     'marker': {'color': '#dc2626', 'size': 6, 'opacity': 0.6}}
                ],
                'layout': {
                    'title': 'MCU Temperature vs CPU Usage (Scatter Plot)',
                    'xaxis': {'title': 'MCU Temperature (°C)'},
                    'yaxis': {'title': 'CPU Usage (%)'},
                    'showlegend': False,
                    'height': 400
                }
            }
            
            charts_html += f'<div id="scatter-mcu-cpu" class="mb-8"></div><script>Plotly.newPlot("scatter-mcu-cpu", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
    
    # SECTION 4: TIME SERIES WITH ALARM ANNOTATIONS
    if telemetry_sorted:
        charts_html += '<h3 id="time-series-analysis" class="text-xl font-semibold text-gray-800 mb-4 mt-8">Time Series Analysis (with Alarm Events)</h3>'
        
        timestamps = [datetime.fromtimestamp(t['timestamp']).isoformat() for t in telemetry_sorted]
        
        # Time Series: Temperatures
        nozzle_temps = [t.get('nozzle_temperature', 0) for t in telemetry_sorted]
        bed_temps = [t.get('bed_temperature', 0) for t in telemetry_sorted]
        
        fig_data = {
            'data': [
                {'x': timestamps, 'y': nozzle_temps, 'type': 'scatter', 'mode': 'lines', 'name': 'Nozzle', 'line': {'color': '#ef4444', 'width': 2}},
                {'x': timestamps, 'y': bed_temps, 'type': 'scatter', 'mode': 'lines', 'name': 'Bed', 'line': {'color': '#f97316', 'width': 2}}
            ],
            'layout': {
                'title': 'Temperature Trends Over Time',
                'xaxis': {'title': 'Time'},
                'yaxis': {'title': 'Temperature (°C)'},
                'hovermode': 'x unified',
                'showlegend': True,
                'height': 400,
                'shapes': alarm_shapes
            }
        }
        
        charts_html += f'<div id="ts-temp" class="mb-8"></div><script>Plotly.newPlot("ts-temp", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
        
        # Time Series: Vibration with fill
        vibrations = [t.get('vibration_rms', 0) for t in telemetry_sorted]
        
        fig_data = {
            'data': [
                {'x': timestamps, 'y': vibrations, 'type': 'scatter', 'mode': 'lines', 'name': 'Vibration',
                 'line': {'color': '#8b5cf6', 'width': 2}, 'fill': 'tozeroy', 'fillcolor': 'rgba(139, 92, 246, 0.2)'}
            ],
            'layout': {
                'title': 'Vibration Analysis Over Time',
                'xaxis': {'title': 'Time'},
                'yaxis': {'title': 'Vibration (G RMS)'},
                'hovermode': 'x unified',
                'height': 400,
                'shapes': alarm_shapes
            }
        }
        
        charts_html += f'<div id="ts-vib" class="mb-8"></div><script>Plotly.newPlot("ts-vib", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
        
        # Time Series: OEE Components
        oee_total = [(t.get('oee_availability', 0) * t.get('oee_performance', 0) * t.get('oee_quality', 0)) * 100 for t in telemetry_sorted]
        availability = [t.get('oee_availability', 0) * 100 for t in telemetry_sorted]
        performance = [t.get('oee_performance', 0) * 100 for t in telemetry_sorted]
        quality = [t.get('oee_quality', 0) * 100 for t in telemetry_sorted]
        
        fig_data = {
            'data': [
                {'x': timestamps, 'y': oee_total, 'type': 'scatter', 'mode': 'lines', 'name': 'Total OEE', 'line': {'color': '#10b981', 'width': 3}},
                {'x': timestamps, 'y': availability, 'type': 'scatter', 'mode': 'lines', 'name': 'Availability', 'line': {'color': '#3b82f6', 'width': 1, 'dash': 'dot'}},
                {'x': timestamps, 'y': performance, 'type': 'scatter', 'mode': 'lines', 'name': 'Performance', 'line': {'color': '#f59e0b', 'width': 1, 'dash': 'dot'}},
                {'x': timestamps, 'y': quality, 'type': 'scatter', 'mode': 'lines', 'name': 'Quality', 'line': {'color': '#ec4899', 'width': 1, 'dash': 'dot'}}
            ],
            'layout': {
                'title': 'OEE Metrics Over Time',
                'xaxis': {'title': 'Time'},
                'yaxis': {'title': 'Percentage (%)'},
                'hovermode': 'x unified',
                'showlegend': True,
                'height': 400,
                'shapes': alarm_shapes
            }
        }
        
        charts_html += f'<div id="ts-oee" class="mb-8"></div><script>Plotly.newPlot("ts-oee", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
        
        # Time Series: Axis Loads
        x_loads = [t.get('x_axis_load', 0) for t in telemetry_sorted]
        y_loads = [t.get('y_axis_load', 0) for t in telemetry_sorted]
        z_loads = [t.get('z_axis_load', 0) for t in telemetry_sorted]
        
        fig_data = {
            'data': [
                {'x': timestamps, 'y': x_loads, 'type': 'scatter', 'mode': 'lines', 'name': 'X-Axis', 'line': {'color': '#ef4444', 'width': 2}},
                {'x': timestamps, 'y': y_loads, 'type': 'scatter', 'mode': 'lines', 'name': 'Y-Axis', 'line': {'color': '#3b82f6', 'width': 2}},
                {'x': timestamps, 'y': z_loads, 'type': 'scatter', 'mode': 'lines', 'name': 'Z-Axis', 'line': {'color': '#10b981', 'width': 2}}
            ],
            'layout': {
                'title': 'Axis Loads Over Time',
                'xaxis': {'title': 'Time'},
                'yaxis': {'title': 'Load (%)'},
                'hovermode': 'x unified',
                'showlegend': True,
                'height': 400,
                'shapes': alarm_shapes
            }
        }
        
        charts_html += f'<div id="ts-loads" class="mb-8"></div><script>Plotly.newPlot("ts-loads", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
        
        # Time Series: Extruder Performance
        extruder_load = [t.get('extruder_load_pct', 0) for t in telemetry_sorted]
        extruder_torque = [t.get('extruder_torque', 0) for t in telemetry_sorted]
        
        fig_data = {
            'data': [
                {'x': timestamps, 'y': extruder_load, 'type': 'scatter', 'mode': 'lines', 'name': 'Load', 
                 'line': {'color': '#f59e0b', 'width': 2}, 'yaxis': 'y'},
                {'x': timestamps, 'y': extruder_torque, 'type': 'scatter', 'mode': 'lines', 'name': 'Torque',
                 'line': {'color': '#ec4899', 'width': 2}, 'yaxis': 'y2'}
            ],
            'layout': {
                'title': 'Extruder Performance Over Time',
                'xaxis': {'title': 'Time'},
                'yaxis': {'title': 'Load (%)', 'side': 'left'},
                'yaxis2': {'title': 'Torque (Nm)', 'side': 'right', 'overlaying': 'y'},
                'hovermode': 'x unified',
                'showlegend': True,
                'height': 400,
                'shapes': alarm_shapes
            }
        }
        
        charts_html += f'<div id="ts-extruder" class="mb-8"></div><script>Plotly.newPlot("ts-extruder", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
    
    # Diagnostics Time Series
    if diagnostics_sorted:
        timestamps = []
        mcu_temps = []
        cpu_usage = []
        
        for diag in diagnostics_sorted:
            ts = int(diag.get('timestamp', 0))
            if ts > 10000000000:
                ts = ts / 1000
            if ts > 0:
                timestamps.append(datetime.fromtimestamp(ts).isoformat())
                mcu_temps.append(float(diag.get('mcu_core_temp_celsius', 0)))
                cpu_usage.append(float(diag.get('mcu_cpu_usage_percent', 0)))
        
        if timestamps:
            fig_data = {
                'data': [
                    {'x': timestamps, 'y': mcu_temps, 'type': 'scatter', 'mode': 'lines', 'name': 'MCU Temp',
                     'line': {'color': '#dc2626', 'width': 2}, 'yaxis': 'y'},
                    {'x': timestamps, 'y': cpu_usage, 'type': 'scatter', 'mode': 'lines', 'name': 'CPU Usage',
                     'line': {'color': '#2563eb', 'width': 2}, 'yaxis': 'y2'}
                ],
                'layout': {
                    'title': 'Diagnostics: MCU Temperature & CPU Usage Over Time',
                    'xaxis': {'title': 'Time'},
                    'yaxis': {'title': 'MCU Temperature (°C)', 'side': 'left'},
                    'yaxis2': {'title': 'CPU Usage (%)', 'side': 'right', 'overlaying': 'y'},
                    'hovermode': 'x unified',
                    'showlegend': True,
                    'height': 400,
                    'shapes': alarm_shapes
                }
            }
            
            charts_html += f'<div id="ts-diag" class="mb-8"></div><script>Plotly.newPlot("ts-diag", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
    
    # SECTION 5: CORRELATION HEATMAP
    if telemetry_sorted and len(telemetry_sorted) > 10:
        charts_html += '<h3 id="correlation-matrix" class="text-xl font-semibold text-gray-800 mb-4 mt-8">Correlation Matrix</h3>'
        
        # Build correlation matrix for key metrics
        import math
        
        metrics = {
            'Nozzle Temp': [t.get('nozzle_temperature', 0) for t in telemetry_sorted if t.get('nozzle_temperature', 0) > 0][:500],
            'Bed Temp': [t.get('bed_temperature', 0) for t in telemetry_sorted if t.get('bed_temperature', 0) > 0][:500],
            'Vibration': [t.get('vibration_rms', 0) for t in telemetry_sorted if t.get('vibration_rms', 0) > 0][:500],
            'X-Load': [t.get('x_axis_load', 0) for t in telemetry_sorted if t.get('x_axis_load', 0) > 0][:500],
            'Y-Load': [t.get('y_axis_load', 0) for t in telemetry_sorted if t.get('y_axis_load', 0) > 0][:500]
        }
        
        # Simple correlation calculation
        metric_names = list(metrics.keys())
        n = len(metric_names)
        corr_matrix = [[0.0 for _ in range(n)] for _ in range(n)]
        
        for i in range(n):
            for j in range(n):
                x = metrics[metric_names[i]]
                y = metrics[metric_names[j]]
                min_len = min(len(x), len(y))
                if min_len > 1:
                    x = x[:min_len]
                    y = y[:min_len]
                    mean_x = sum(x) / len(x)
                    mean_y = sum(y) / len(y)
                    num = sum((x[k] - mean_x) * (y[k] - mean_y) for k in range(len(x)))
                    denom_x = math.sqrt(sum((x[k] - mean_x)**2 for k in range(len(x))))
                    denom_y = math.sqrt(sum((y[k] - mean_y)**2 for k in range(len(y))))
                    if denom_x > 0 and denom_y > 0:
                        corr_matrix[i][j] = num / (denom_x * denom_y)
                    else:
                        corr_matrix[i][j] = 0
        
        fig_data = {
            'data': [
                {'z': corr_matrix, 'x': metric_names, 'y': metric_names, 'type': 'heatmap',
                 'colorscale': 'RdBu', 'zmid': 0, 'text': [[f'{val:.2f}' for val in row] for row in corr_matrix],
                 'texttemplate': '%{text}', 'textfont': {'size': 10}}
            ],
            'layout': {
                'title': 'Correlation Matrix Heatmap',
                'xaxis': {'title': ''},
                'yaxis': {'title': ''},
                'height': 500
            }
        }
        
        charts_html += f'<div id="heatmap-corr" class="mb-8"></div><script>Plotly.newPlot("heatmap-corr", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
    
    # SECTION 6.5: DIAGNOSTICS ANALYSIS - MULTI-AXIS CHARTS
    if diagnostics_sorted:
        charts_html += '</div>'  # Close telemetry section
        charts_html += '<div class="bg-white rounded-lg shadow-sm border border-gray-200 p-6 mb-6">'
        charts_html += '<h2 id="diagnostics-analysis" class="text-2xl font-bold text-gray-900 mb-6">Diagnostics Analysis</h2>'
        charts_html += '<p class="text-gray-600 mb-6">Comprehensive multi-axis analysis of MCU, stepper motors, power systems, and device health metrics</p>'
        
        # Prepare timestamps for diagnostics
        diag_timestamps = []
        for diag in diagnostics_sorted:
            ts = int(diag.get('timestamp', 0))
            if ts > 10000000000:
                ts = ts / 1000
            if ts > 0:
                diag_timestamps.append(datetime.fromtimestamp(ts).isoformat())
        
        if diag_timestamps:
            # Chart 1: MCU Health Dashboard (3 y-axes)
            mcu_temps = [float(d.get('mcu_core_temp_celsius', 0)) for d in diagnostics_sorted]
            cpu_usages = [float(d.get('mcu_cpu_usage_percent', 0)) for d in diagnostics_sorted]
            ram_usages = [(float(d.get('mcu_ram_used_kb', 0)) / float(d.get('mcu_ram_total_kb', 128.0))) * 100 for d in diagnostics_sorted]
            
            fig_data = {
                'data': [
                    {'x': diag_timestamps, 'y': mcu_temps, 'type': 'scatter', 'mode': 'lines', 'name': 'MCU Temp', 
                     'line': {'color': '#dc2626', 'width': 2}, 'yaxis': 'y'},
                    {'x': diag_timestamps, 'y': cpu_usages, 'type': 'scatter', 'mode': 'lines', 'name': 'CPU Usage',
                     'line': {'color': '#2563eb', 'width': 2}, 'yaxis': 'y2'},
                    {'x': diag_timestamps, 'y': ram_usages, 'type': 'scatter', 'mode': 'lines', 'name': 'RAM Usage',
                     'line': {'color': '#16a34a', 'width': 2}, 'yaxis': 'y3'}
                ],
                'layout': {
                    'title': 'MCU Health Dashboard',
                    'xaxis': {'title': 'Time'},
                    'yaxis': {'title': 'MCU Temp (°C)', 'side': 'left', 'color': '#dc2626'},
                    'yaxis2': {'title': 'CPU Usage (%)', 'side': 'right', 'overlaying': 'y', 'color': '#2563eb'},
                    'yaxis3': {'title': 'RAM Usage (%)', 'side': 'right', 'overlaying': 'y', 'position': 0.95, 'color': '#16a34a'},
                    'hovermode': 'x unified',
                    'showlegend': True,
                    'height': 450,
                    'shapes': alarm_shapes
                }
            }
            charts_html += f'<div id="diag-mcu-health" class="mb-8"></div><script>Plotly.newPlot("diag-mcu-health", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
            
            # Chart 2: Stepper Motor Temperatures (4 lines on single axis)
            x_stepper_temps = [float(d.get('x_stepper_driver_temp_celsius', 0)) for d in diagnostics_sorted]
            y_stepper_temps = [float(d.get('y_stepper_driver_temp_celsius', 0)) for d in diagnostics_sorted]
            z_stepper_temps = [float(d.get('z_stepper_driver_temp_celsius', 0)) for d in diagnostics_sorted]
            e_stepper_temps = [float(d.get('extruder_stepper_driver_temp_celsius', 0)) for d in diagnostics_sorted]
            
            fig_data = {
                'data': [
                    {'x': diag_timestamps, 'y': x_stepper_temps, 'type': 'scatter', 'mode': 'lines', 'name': 'X-Stepper', 'line': {'color': '#ef4444', 'width': 2}},
                    {'x': diag_timestamps, 'y': y_stepper_temps, 'type': 'scatter', 'mode': 'lines', 'name': 'Y-Stepper', 'line': {'color': '#3b82f6', 'width': 2}},
                    {'x': diag_timestamps, 'y': z_stepper_temps, 'type': 'scatter', 'mode': 'lines', 'name': 'Z-Stepper', 'line': {'color': '#10b981', 'width': 2}},
                    {'x': diag_timestamps, 'y': e_stepper_temps, 'type': 'scatter', 'mode': 'lines', 'name': 'Extruder', 'line': {'color': '#f59e0b', 'width': 2}}
                ],
                'layout': {
                    'title': 'Stepper Motor Driver Temperatures',
                    'xaxis': {'title': 'Time'},
                    'yaxis': {'title': 'Temperature (°C)'},
                    'hovermode': 'x unified',
                    'showlegend': True,
                    'height': 400,
                    'shapes': alarm_shapes
                }
            }
            charts_html += f'<div id="diag-stepper-temps" class="mb-8"></div><script>Plotly.newPlot("diag-stepper-temps", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
            
            # Chart 3: Power System Analysis (2 y-axes)
            psu_temps = [float(d.get('psu_temp_celsius', 0)) for d in diagnostics_sorted]
            psu_currents = [float(d.get('psu_current_total_amps', 0)) for d in diagnostics_sorted]
            
            fig_data = {
                'data': [
                    {'x': diag_timestamps, 'y': psu_temps, 'type': 'scatter', 'mode': 'lines', 'name': 'PSU Temp',
                     'line': {'color': '#dc2626', 'width': 2}, 'yaxis': 'y'},
                    {'x': diag_timestamps, 'y': psu_currents, 'type': 'scatter', 'mode': 'lines', 'name': 'Total Current',
                     'line': {'color': '#2563eb', 'width': 2}, 'yaxis': 'y2'}
                ],
                'layout': {
                    'title': 'Power Supply System Analysis',
                    'xaxis': {'title': 'Time'},
                    'yaxis': {'title': 'PSU Temperature (°C)', 'side': 'left', 'color': '#dc2626'},
                    'yaxis2': {'title': 'Current Draw (Amps)', 'side': 'right', 'overlaying': 'y', 'color': '#2563eb'},
                    'hovermode': 'x unified',
                    'showlegend': True,
                    'height': 400,
                    'shapes': alarm_shapes
                }
            }
            charts_html += f'<div id="diag-power-system" class="mb-8"></div><script>Plotly.newPlot("diag-power-system", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
            
            # Chart 4: Heater Performance (2 y-axes)
            nozzle_pwm = [float(d.get('nozzle_heater_pwm_percent', 0)) for d in diagnostics_sorted]
            bed_pwm = [float(d.get('bed_heater_pwm_percent', 0)) for d in diagnostics_sorted]
            nozzle_power = [float(d.get('nozzle_heater_power_watts', 0)) for d in diagnostics_sorted]
            bed_power = [float(d.get('bed_heater_power_watts', 0)) for d in diagnostics_sorted]
            
            fig_data = {
                'data': [
                    {'x': diag_timestamps, 'y': nozzle_pwm, 'type': 'scatter', 'mode': 'lines', 'name': 'Nozzle PWM',
                     'line': {'color': '#ef4444', 'width': 2}, 'yaxis': 'y'},
                    {'x': diag_timestamps, 'y': bed_pwm, 'type': 'scatter', 'mode': 'lines', 'name': 'Bed PWM',
                     'line': {'color': '#f97316', 'width': 2}, 'yaxis': 'y'},
                    {'x': diag_timestamps, 'y': nozzle_power, 'type': 'scatter', 'mode': 'lines', 'name': 'Nozzle Power',
                     'line': {'color': '#dc2626', 'width': 2, 'dash': 'dot'}, 'yaxis': 'y2'},
                    {'x': diag_timestamps, 'y': bed_power, 'type': 'scatter', 'mode': 'lines', 'name': 'Bed Power',
                     'line': {'color': '#ea580c', 'width': 2, 'dash': 'dot'}, 'yaxis': 'y2'}
                ],
                'layout': {
                    'title': 'Heater Control Performance',
                    'xaxis': {'title': 'Time'},
                    'yaxis': {'title': 'PWM Duty Cycle (%)', 'side': 'left'},
                    'yaxis2': {'title': 'Power Consumption (Watts)', 'side': 'right', 'overlaying': 'y'},
                    'hovermode': 'x unified',
                    'showlegend': True,
                    'height': 400,
                    'shapes': alarm_shapes
                }
            }
            charts_html += f'<div id="diag-heater-perf" class="mb-8"></div><script>Plotly.newPlot("diag-heater-perf", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
            
            # Chart 5: Cooling System (3 fans on single axis)
            hotend_fan = [int(d.get('cooling_fan_hotend_rpm', 0)) for d in diagnostics_sorted]
            part_fan = [int(d.get('cooling_fan_part_rpm', 0)) for d in diagnostics_sorted]
            board_fan = [int(d.get('cooling_fan_board_rpm', 0)) for d in diagnostics_sorted]
            
            fig_data = {
                'data': [
                    {'x': diag_timestamps, 'y': hotend_fan, 'type': 'scatter', 'mode': 'lines', 'name': 'Hotend Fan', 'line': {'color': '#dc2626', 'width': 2}},
                    {'x': diag_timestamps, 'y': part_fan, 'type': 'scatter', 'mode': 'lines', 'name': 'Part Fan', 'line': {'color': '#2563eb', 'width': 2}},
                    {'x': diag_timestamps, 'y': board_fan, 'type': 'scatter', 'mode': 'lines', 'name': 'Board Fan', 'line': {'color': '#16a34a', 'width': 2}}
                ],
                'layout': {
                    'title': 'Cooling System Performance',
                    'xaxis': {'title': 'Time'},
                    'yaxis': {'title': 'Fan Speed (RPM)'},
                    'hovermode': 'x unified',
                    'showlegend': True,
                    'height': 400,
                    'shapes': alarm_shapes
                }
            }
            charts_html += f'<div id="diag-cooling" class="mb-8"></div><script>Plotly.newPlot("diag-cooling", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
            
            # Chart 6: System Load & Errors (2 y-axes)
            motion_queue = [int(d.get('motion_planner_queue_usage', 0)) for d in diagnostics_sorted]
            gcode_queue = [int(d.get('gcode_command_queue_usage', 0)) for d in diagnostics_sorted]
            error_count = [int(d.get('error_log_entries_count', 0)) for d in diagnostics_sorted]
            warning_count = [int(d.get('warning_log_entries_count', 0)) for d in diagnostics_sorted]
            
            fig_data = {
                'data': [
                    {'x': diag_timestamps, 'y': motion_queue, 'type': 'scatter', 'mode': 'lines', 'name': 'Motion Queue',
                     'line': {'color': '#2563eb', 'width': 2}, 'yaxis': 'y'},
                    {'x': diag_timestamps, 'y': gcode_queue, 'type': 'scatter', 'mode': 'lines', 'name': 'G-code Queue',
                     'line': {'color': '#16a34a', 'width': 2}, 'yaxis': 'y'},
                    {'x': diag_timestamps, 'y': error_count, 'type': 'scatter', 'mode': 'lines', 'name': 'Errors',
                     'line': {'color': '#dc2626', 'width': 2}, 'yaxis': 'y2'},
                    {'x': diag_timestamps, 'y': warning_count, 'type': 'scatter', 'mode': 'lines', 'name': 'Warnings',
                     'line': {'color': '#f59e0b', 'width': 2}, 'yaxis': 'y2'}
                ],
                'layout': {
                    'title': 'System Load & Error Analysis',
                    'xaxis': {'title': 'Time'},
                    'yaxis': {'title': 'Queue Usage (items)', 'side': 'left'},
                    'yaxis2': {'title': 'Error/Warning Count', 'side': 'right', 'overlaying': 'y'},
                    'hovermode': 'x unified',
                    'showlegend': True,
                    'height': 400,
                    'shapes': alarm_shapes
                }
            }
            charts_html += f'<div id="diag-system-load" class="mb-8"></div><script>Plotly.newPlot("diag-system-load", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
            
            # Chart 7: Stepper Performance (2 y-axes with step counts and missed steps)
            x_steps_total = [int(d.get('x_stepper_step_count_total', 0)) / 1000000 for d in diagnostics_sorted]  # Convert to millions
            x_missed = [int(d.get('x_stepper_missed_steps_count', 0)) for d in diagnostics_sorted]
            y_steps_total = [int(d.get('y_stepper_step_count_total', 0)) / 1000000 for d in diagnostics_sorted]
            y_missed = [int(d.get('y_stepper_missed_steps_count', 0)) for d in diagnostics_sorted]
            
            fig_data = {
                'data': [
                    {'x': diag_timestamps, 'y': x_steps_total, 'type': 'scatter', 'mode': 'lines', 'name': 'X Total Steps (M)',
                     'line': {'color': '#ef4444', 'width': 2}, 'yaxis': 'y'},
                    {'x': diag_timestamps, 'y': y_steps_total, 'type': 'scatter', 'mode': 'lines', 'name': 'Y Total Steps (M)',
                     'line': {'color': '#3b82f6', 'width': 2}, 'yaxis': 'y'},
                    {'x': diag_timestamps, 'y': x_missed, 'type': 'scatter', 'mode': 'lines+markers', 'name': 'X Missed',
                     'line': {'color': '#dc2626', 'width': 2}, 'marker': {'size': 4}, 'yaxis': 'y2'},
                    {'x': diag_timestamps, 'y': y_missed, 'type': 'scatter', 'mode': 'lines+markers', 'name': 'Y Missed',
                     'line': {'color': '#2563eb', 'width': 2}, 'marker': {'size': 4}, 'yaxis': 'y2'}
                ],
                'layout': {
                    'title': 'Stepper Performance: Steps vs Missed Steps',
                    'xaxis': {'title': 'Time'},
                    'yaxis': {'title': 'Total Steps (Millions)', 'side': 'left'},
                    'yaxis2': {'title': 'Missed Steps (count)', 'side': 'right', 'overlaying': 'y'},
                    'hovermode': 'x unified',
                    'showlegend': True,
                    'height': 400,
                    'shapes': alarm_shapes
                }
            }
            charts_html += f'<div id="diag-stepper-perf" class="mb-8"></div><script>Plotly.newPlot("diag-stepper-perf", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
        
        charts_html += '</div>'  # Close diagnostics section
        charts_html += '<div class="bg-white rounded-lg shadow-sm border border-gray-200 p-6 mb-6">'  # Reopen for alarm timeline
    
    # SECTION 6: ALARM TIMELINE WITH OEE
    if alarms and telemetry_sorted:
        charts_html += '<h3 id="alarm-timeline" class="text-xl font-semibold text-gray-800 mb-4 mt-8">Alarm Timeline Analysis</h3>'
        
        # Build telemetry lookup by timestamp for OEE matching
        telemetry_by_ts = {t['timestamp']: t for t in telemetry_sorted}
        
        # Process alarms and match to OEE
        alarm_times = []
        alarm_oee = []
        alarm_colors = []
        alarm_texts = []
        alarm_sizes = []
        
        severity_color_map = {
            'CRITICAL': '#ef4444',
            'MEDIUM': '#f59e0b',
            'LOW': '#3b82f6'
        }
        
        severity_size_map = {
            'CRITICAL': 14,
            'MEDIUM': 10,
            'LOW': 8
        }
        
        for alarm in alarms:
            # Parse alarm timestamp (epoch seconds)
            ts = int(alarm.get('timestamp', 0))
            if ts > 10000000000:
                ts = ts / 1000  # Convert milliseconds to seconds
            
            if ts > 0:
                # Find nearest telemetry OEE value
                nearest_telemetry = min(telemetry_sorted, key=lambda t: abs(t['timestamp'] - ts))
                oee = (nearest_telemetry.get('oee_availability', 0) * 
                       nearest_telemetry.get('oee_performance', 0) * 
                       nearest_telemetry.get('oee_quality', 0)) * 100
                
                alarm_times.append(datetime.fromtimestamp(ts).isoformat())
                alarm_oee.append(oee)
                
                severity = alarm.get('severity', 'UNKNOWN')
                alarm_colors.append(severity_color_map.get(severity, '#6b7280'))
                alarm_sizes.append(severity_size_map.get(severity, 10))
                
                # Build hover text
                alarm_type = alarm.get('type', 'UNKNOWN')
                alarm_msg = alarm.get('message', 'No message')
                timestamp_str = datetime.fromtimestamp(ts).strftime('%Y-%m-%d %H:%M:%S')
                hover_text = f"<b>{severity}</b><br>{alarm_type}<br>{alarm_msg}<br>{timestamp_str}<br>OEE: {oee:.1f}%"
                alarm_texts.append(hover_text)
        
        if alarm_times:
            fig_data = {
                'data': [
                    {
                        'x': alarm_times,
                        'y': alarm_oee,
                        'type': 'scatter',
                        'mode': 'markers',
                        'name': 'Alarms',
                        'marker': {
                            'color': alarm_colors,
                            'size': alarm_sizes,
                            'opacity': 0.8,
                            'line': {'width': 1, 'color': 'white'}
                        },
                        'text': alarm_texts,
                        'hovertemplate': '%{text}<extra></extra>'
                    }
                ],
                'layout': {
                    'title': 'Alarm Timeline vs OEE',
                    'xaxis': {'title': 'Time'},
                    'yaxis': {'title': 'OEE (%)'},
                    'hovermode': 'closest',
                    'showlegend': False,
                    'height': 400
                }
            }
            
            charts_html += f'<div id="alarm-timeline" class="mb-8"></div><script>Plotly.newPlot("alarm-timeline", {json.dumps(fig_data["data"])}, {json.dumps(fig_data["layout"])}, {{responsive: true}});</script>'
    
    charts_html += '</div>'
    
    return charts_html

def cors_headers():
    """Return CORS headers for API responses"""
    return {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type,X-Amz-Date,Authorization,X-Api-Key,X-Amz-Security-Token',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS'
    }

def error_response(status_code, message):
    """Return error response"""
    return {
        'statusCode': status_code,
        'headers': cors_headers(),
        'body': json.dumps({'error': message})
    }

def decimal_default(obj):
    """JSON serializer for Decimal types"""
    from decimal import Decimal
    if isinstance(obj, Decimal):
        return float(obj)
    raise TypeError(f"Object of type {type(obj)} is not JSON serializable")
