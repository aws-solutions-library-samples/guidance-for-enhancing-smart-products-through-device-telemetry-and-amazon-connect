import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { 
  ArrowLeft, 
  RefreshCw, 
  MessageSquare,
  AlertTriangle,
  TrendingUp,
  Activity,
  Thermometer,
  Zap
} from 'lucide-react';
import ChatWidget from './ChatWidget';
import PrinterIcon from './PrinterIcon';
import { 
  LineChart, 
  Line, 
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip, 
  Legend,
  ResponsiveContainer 
} from 'recharts';
import { apiService } from '../services/api';
import { SCENARIOS } from '../constants';
import { format } from 'date-fns';

function DeviceDetail() {
  const { deviceId } = useParams();
  const navigate = useNavigate();
  
  const [device, setDevice] = useState(null);
  const [alerts, setAlerts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sendingCommand, setSendingCommand] = useState(false);
  const [telemetryHistory, setTelemetryHistory] = useState([]);
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [chatSession, setChatSession] = useState(null);
  const [diagnosticsEnabled, setDiagnosticsEnabled] = useState(() => {
    // Load initial state from localStorage
    const saved = localStorage.getItem(`diagnostics-${deviceId}`);
    return saved === 'true';
  });
  const [togglingDiagnostics, setTogglingDiagnostics] = useState(false);
  const [diagnosticsStartTime, setDiagnosticsStartTime] = useState(() => {
    // Load diagnostics start time from localStorage
    const saved = localStorage.getItem(`diagnostics-start-${deviceId}`);
    return saved ? parseInt(saved) : null;
  });
  const [showBanner, setShowBanner] = useState(false);
  const [bannerMessage, setBannerMessage] = useState('');
  const [triggeringDeepDive, setTriggeringDeepDive] = useState(false);
  const [deepDiveAvailable, setDeepDiveAvailable] = useState(false);

  const loadDeviceData = async () => {
    try {
      setLoading(true);
      const [status, deviceAlerts] = await Promise.all([
        apiService.fetchDeviceStatus(deviceId),
        apiService.fetchDeviceAlerts(deviceId)
      ]);
      
      setDevice(status);
      setAlerts(deviceAlerts);
      
      // Simulate telemetry history (in real app, fetch from Athena)
      if (status) {
        // Calculate OEE from flat structure (values are 0-1, multiply by 100 for chart)
        const availability = parseFloat(status.availability) || 0;
        const performance = parseFloat(status.performance) || 0;
        const quality = parseFloat(status.quality) || 0;
        const oee_total = availability * performance * quality;
        
        const newPoint = {
          time: format(new Date(), 'HH:mm:ss'),
          temperature: parseFloat(status.nozzle_temp) || 0,
          efficiency: oee_total * 100,
          power: parseInt(status.extruder_load_pct) || 0,
          vibration: parseFloat(status.vibration) || 0
        };
        
        setTelemetryHistory(prev => [...prev.slice(-19), newPoint]);
      }
    } catch (error) {
      console.error('Error loading device data:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDeviceData();
    const interval = setInterval(loadDeviceData, 10000);
    return () => clearInterval(interval);
  }, [deviceId]);

  // Persist diagnostics state to localStorage
  useEffect(() => {
    localStorage.setItem(`diagnostics-${deviceId}`, diagnosticsEnabled.toString());
  }, [diagnosticsEnabled, deviceId]);

  const handleScenarioChange = async (scenario) => {
    try {
      setSendingCommand(true);
      await apiService.sendCommand(deviceId, scenario);
      
      // Reload data after a short delay
      setTimeout(loadDeviceData, 2000);
    } catch (error) {
      alert('Failed to send command. Make sure CommandLambda is deployed.');
    } finally {
      setSendingCommand(false);
    }
  };

  const handleContactSupport = async () => {
    try {
      // Send COMPLETE device state to Connect chat
      const activeAlerts = alerts.filter(a => a.status === 'ACTIVE');
      
      // Include the full device object plus alerts
      const deviceContext = {
        ...device,  // Include ALL fields from device state
        active_alerts_count: activeAlerts.length,
        active_alerts: activeAlerts
      };
      
      // Start the chat session with complete context
      const session = await apiService.startConnectChat(deviceId, deviceContext);
      
      // Open chat widget with session
      setChatSession(session);
      setIsChatOpen(true);
    } catch (error) {
      console.error('Error starting chat:', error);
      alert('Failed to start chat. Please check the console for details.');
    }
  };

  const handleToggleDiagnostics = async () => {
    try {
      setTogglingDiagnostics(true);
      const newState = !diagnosticsEnabled;
      
      // Send start_diagnostics or stop_diagnostics command
      const command = newState ? 'start_diagnostics' : 'stop_diagnostics';
      
      // Send simple command payload: { "command": "start_diagnostics" } or { "command": "stop_diagnostics" }
      await fetch(`${apiService.baseUrl}/device/${deviceId}/command`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ command })
      });
      
      setDiagnosticsEnabled(newState);
      
      // Track diagnostics start time
      if (newState) {
        const startTime = Date.now();
        setDiagnosticsStartTime(startTime);
        localStorage.setItem(`diagnostics-start-${deviceId}`, startTime.toString());
      } else {
        setDiagnosticsStartTime(null);
        localStorage.removeItem(`diagnostics-start-${deviceId}`);
        setDeepDiveAvailable(false);
      }
      
      // Show banner feedback
      setBannerMessage(`Diagnostics ${newState ? 'started' : 'stopped'} for ${deviceId}`);
      setShowBanner(true);
      setTimeout(() => setShowBanner(false), 5000);
    } catch (error) {
      console.error('Error toggling diagnostics:', error);
      setBannerMessage('Failed to toggle diagnostics. Please try again.');
      setShowBanner(true);
      setTimeout(() => setShowBanner(false), 5000);
    } finally {
      setTogglingDiagnostics(false);
    }
  };

  const handleTriggerDeepDive = async () => {
    try {
      setTriggeringDeepDive(true);
      
      const response = await fetch(`${apiService.baseUrl}/device/${deviceId}/deep-dive`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        }
      });
      
      const result = await response.json();
      
      if (response.ok) {
        // Create clickable link in banner
        const linkHtml = `Deep-dive report generated! <a href="${result.presigned_url}" target="_blank" rel="noopener noreferrer" style="color: #2563eb; text-decoration: underline; font-weight: 600;">View Report →</a>`;
        setBannerMessage(linkHtml);
        setShowBanner(true);
        setTimeout(() => setShowBanner(false), 10000); // Show for 10 seconds
        console.log('Deep-dive result:', result);
      } else {
        throw new Error(result.error || 'Failed to trigger deep-dive');
      }
    } catch (error) {
      console.error('Error triggering deep-dive:', error);
      setBannerMessage('Failed to trigger deep-dive analysis. Please try again.');
      setShowBanner(true);
      setTimeout(() => setShowBanner(false), 5000);
    } finally {
      setTriggeringDeepDive(false);
    }
  };

  // Check if deep-dive is available (diagnostics running for 3+ minutes)
  // AND auto-stop diagnostics after 5 minutes
  useEffect(() => {
    if (!diagnosticsEnabled || !diagnosticsStartTime) {
      setDeepDiveAvailable(false);
      return;
    }
    
    const checkAvailability = () => {
      const elapsed = Date.now() - diagnosticsStartTime;
      const threeMinutes = 3 * 60 * 1000;
      const fiveMinutes = 5 * 60 * 1000;
      
      setDeepDiveAvailable(elapsed >= threeMinutes);
      
      // Auto-stop after 5 minutes
      if (elapsed >= fiveMinutes) {
        handleToggleDiagnostics(); // This will turn diagnostics off
        setBannerMessage('Diagnostics automatically stopped after 5 minutes');
        setShowBanner(true);
        setTimeout(() => setShowBanner(false), 5000);
      }
    };
    
    // Check immediately
    checkAvailability();
    
    // Check every 10 seconds
    const interval = setInterval(checkAvailability, 10000);
    return () => clearInterval(interval);
  }, [diagnosticsEnabled, diagnosticsStartTime]);

  if (loading && !device) {
    return (
      <div className="space-y-6">
        <div className="card animate-pulse h-64"></div>
      </div>
    );
  }

  if (!device) {
    return (
      <div className="text-center py-12">
        <AlertTriangle className="h-12 w-12 text-gray-400 mx-auto mb-4" />
        <h3 className="text-lg font-medium text-gray-900 mb-2">Device Not Found</h3>
        <button onClick={() => navigate('/')} className="btn-primary mt-4">
          <ArrowLeft className="h-4 w-4 inline mr-2" />
          Back to Dashboard
        </button>
      </div>
    );
  }

  // Parse values directly from flat API response structure
  const activeAlerts = alerts.filter(a => a.status === 'ACTIVE');
  const nozzle_temp = parseFloat(device.nozzle_temp) || 0;
  const bed_temp = parseFloat(device.bed_temp) || 0;
  const chamber_temp = parseFloat(device.chamber_temp) || 0;
  const vibration = parseFloat(device.vibration) || 0;
  const extruder_load_pct = parseInt(device.extruder_load_pct) || 0;
  const extruder_torque = parseFloat(device.extruder_torque) || 0;
  const filament_remaining = parseFloat(device.filament_remaining) || 0;
  
  // OEE calculation from flat structure
  const availability = parseFloat(device.availability) || 0;
  const performance = parseFloat(device.performance) || 0;
  const quality = parseFloat(device.quality) || 0;
  const oee_total = availability * performance * quality;
  
  const execution_state = device.execution_state || 'UNKNOWN';
  const condition_level = device.condition_level || 'NORMAL';
  const building_id = device.building_id || 'Unknown';
  const floor = device.floor || 'N/A';
  const zone = device.zone || 'N/A';
  const firmware_version = device.firmware_version || 'Unknown';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <button 
          onClick={() => navigate('/')}
          className="flex items-center gap-2 text-gray-600 hover:text-gray-900"
        >
          <ArrowLeft className="h-5 w-5" />
          Back to Dashboard
        </button>
        
        <div className="flex items-center gap-3">
          {/* Diagnostics Toggle */}
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium text-gray-700">Diagnostics</span>
            <button
              onClick={handleToggleDiagnostics}
              disabled={togglingDiagnostics}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 ${
                diagnosticsEnabled ? 'bg-green-600' : 'bg-gray-300'
              } ${togglingDiagnostics ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
              role="switch"
              aria-checked={diagnosticsEnabled}
              aria-label="Toggle diagnostics"
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  diagnosticsEnabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
            {togglingDiagnostics && (
              <span className="text-xs text-gray-500">Updating...</span>
            )}
          </div>

          <button
            onClick={handleContactSupport}
            className="btn-primary flex items-center gap-2"
          >
            <MessageSquare className="h-4 w-4" />
            Contact Support
          </button>
          
          <button
            onClick={loadDeviceData}
            disabled={loading}
            className="btn bg-white border border-gray-300 text-gray-700 hover:bg-gray-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Info Banner */}
      {showBanner && (
        <div className="bg-blue-50 border-l-4 border-blue-500 p-4 rounded">
          <div className="flex items-center">
            <Activity className="h-5 w-5 text-blue-500 mr-3" />
            <div 
              className="text-sm text-blue-700" 
              dangerouslySetInnerHTML={{ __html: bannerMessage }}
            />
          </div>
        </div>
      )}

      {/* Deep-dive Trigger Button */}
      {diagnosticsEnabled && (
        <div className="card bg-purple-50 border-2 border-purple-200">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-lg font-semibold text-purple-900 mb-1">Diagnostics Deep-Dive Analysis</h3>
              <p className="text-sm text-purple-700">
                {deepDiveAvailable 
                  ? 'Generate a comprehensive HTML report combining telemetry and diagnostics data.'
                  : 'Deep-dive analysis will be available after 3 minutes of diagnostics collection.'}
              </p>
              {diagnosticsStartTime && !deepDiveAvailable && (
                <p className="text-xs text-purple-600 mt-1">
                  Time elapsed: {Math.floor((Date.now() - diagnosticsStartTime) / 60000)} min / 3 min required
                </p>
              )}
            </div>
            <button
              onClick={handleTriggerDeepDive}
              disabled={!deepDiveAvailable || triggeringDeepDive}
              className={`btn flex items-center gap-2 ${
                deepDiveAvailable 
                  ? 'bg-purple-600 text-white hover:bg-purple-700' 
                  : 'bg-gray-300 text-gray-500 cursor-not-allowed'
              } ${triggeringDeepDive ? 'opacity-50' : ''}`}
            >
              <Activity className="h-4 w-4" />
              {triggeringDeepDive ? 'Generating...' : 'Trigger Deep-Dive'}
            </button>
          </div>
        </div>
      )}

      {/* Device Header */}
      <div className="card">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-3xl font-bold text-gray-900 mb-2 flex items-center gap-3">
              <PrinterIcon width={64} height={64} />
              {deviceId}
            </h1>
            <p className="text-gray-600">
              {building_id} - Floor {floor}, {zone}
            </p>
            <p className="text-sm text-gray-500 mt-1">
              Firmware: {firmware_version}
            </p>
          </div>
          
          <div className="text-right">
            <span className={`inline-block px-4 py-2 rounded-lg font-semibold text-sm ${
              execution_state === 'ACTIVE' ? 'bg-green-100 text-green-800' :
              execution_state === 'WARNING' ? 'bg-yellow-100 text-yellow-800' :
              execution_state === 'FAULT' ? 'bg-red-100 text-red-800' :
              'bg-gray-100 text-gray-800'
            }`}>
              {execution_state}
            </span>
            <p className="text-xs text-gray-500 mt-2">
              Last Update: {device.last_update 
                ? format(new Date(parseInt(device.last_update)), 'PPpp')
                : 'Never'}
            </p>
          </div>
        </div>
      </div>

      {/* Active Alerts */}
      {activeAlerts.length > 0 && (
        <div className="card bg-red-50 border-2 border-red-200">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-6 w-6 text-red-600 flex-shrink-0 mt-1" />
            <div className="flex-1">
              <h3 className="font-semibold text-red-900 mb-2">
                {activeAlerts.length} Active Alert{activeAlerts.length > 1 ? 's' : ''}
              </h3>
              <div className="space-y-2">
                {activeAlerts.slice(0, 3).map(alert => (
                  <div key={alert.alert_id} className="bg-white rounded p-3 border border-red-200">
                    <div className="flex items-start justify-between">
                      <div>
                        <p className="font-medium text-red-900">{alert.type}</p>
                        <p className="text-sm text-red-700 mt-1">{alert.message}</p>
                        <p className="text-xs text-red-600 mt-2">
                          Recommended: {alert.recommended_action}
                        </p>
                      </div>
                      <span className={`px-2 py-1 rounded text-xs font-medium ${
                        alert.severity === 'CRITICAL' ? 'bg-red-100 text-red-800' :
                        alert.severity === 'MEDIUM' ? 'bg-yellow-100 text-yellow-800' :
                        'bg-blue-100 text-blue-800'
                      }`}>
                        {alert.severity}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Current Metrics */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="card">
          <div className="flex items-center gap-3 mb-2">
            <Thermometer className="h-5 w-5 text-blue-600" />
            <h3 className="text-sm font-medium text-gray-600">Nozzle Temp</h3>
          </div>
          <p className="text-3xl font-bold text-gray-900">{nozzle_temp > 0 ? nozzle_temp.toFixed(1) : '--'}°C</p>
          <p className="text-sm text-gray-500 mt-1">Bed: {bed_temp > 0 ? bed_temp.toFixed(1) : '--'}°C</p>
          <p className="text-xs text-gray-400 mt-1">Chamber: {chamber_temp > 0 ? chamber_temp.toFixed(1) : '--'}°C</p>
        </div>

        <div className="card">
          <div className="flex items-center gap-3 mb-2">
            <Activity className="h-5 w-5 text-green-600" />
            <h3 className="text-sm font-medium text-gray-600">OEE</h3>
          </div>
          <p className="text-3xl font-bold text-gray-900">
            {oee_total > 0 ? (oee_total * 100).toFixed(0) : '--'}%
          </p>
          <p className="text-xs text-gray-500 mt-1">
            A: {availability > 0 ? (availability * 100).toFixed(0) : '--'}% | 
            P: {performance > 0 ? (performance * 100).toFixed(0) : '--'}% | 
            Q: {quality > 0 ? (quality * 100).toFixed(0) : '--'}%
          </p>
        </div>

        <div className="card">
          <div className="flex items-center gap-3 mb-2">
            <Zap className="h-5 w-5 text-yellow-600" />
            <h3 className="text-sm font-medium text-gray-600">Extruder</h3>
          </div>
          <p className="text-3xl font-bold text-gray-900">
            {extruder_load_pct}%
          </p>
          <p className="text-sm text-gray-500 mt-1">Torque: {extruder_torque > 0 ? extruder_torque.toFixed(2) : '--'} Nm</p>
          <p className="text-xs text-gray-400 mt-1">Velocity: {device.extruder_velocity || '--'} RPM</p>
        </div>

        <div className="card">
          <div className="flex items-center gap-3 mb-2">
            <TrendingUp className="h-5 w-5 text-purple-600" />
            <h3 className="text-sm font-medium text-gray-600">Vibration</h3>
          </div>
          <p className="text-3xl font-bold text-gray-900">
            {vibration > 0 ? vibration.toFixed(3) : '--'}
          </p>
          <p className="text-sm text-gray-500 mt-1">G (RMS)</p>
          {device.vibration_threshold_exceeded && (
            <p className="text-xs text-red-600 mt-1">⚠️ Threshold Exceeded</p>
          )}
        </div>
      </div>

      {/* Additional Detailed Metrics */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Axis Loads */}
        <div className="card">
          <h3 className="text-sm font-semibold text-gray-900 mb-3">Axis Load</h3>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-600">X-Axis</span>
              <span className="text-sm font-medium text-gray-900">
                {device.x_axis_load || '--'}%
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-600">Y-Axis</span>
              <span className="text-sm font-medium text-gray-900">
                {device.y_axis_load || '--'}%
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-600">Z-Axis</span>
              <span className="text-sm font-medium text-gray-900">
                {device.z_axis_load || '--'}%
              </span>
            </div>
          </div>
        </div>

        {/* Current Position */}
        <div className="card">
          <h3 className="text-sm font-semibold text-gray-900 mb-3">Print Head Position</h3>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-600">X Position</span>
              <span className="text-sm font-medium text-gray-900">
                {device.position_x ? parseFloat(device.position_x).toFixed(2) : '--'} mm
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-600">Y Position</span>
              <span className="text-sm font-medium text-gray-900">
                {device.position_y ? parseFloat(device.position_y).toFixed(2) : '--'} mm
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-600">Z Position</span>
              <span className="text-sm font-medium text-gray-900">
                {device.position_z ? parseFloat(device.position_z).toFixed(2) : '--'} mm
              </span>
            </div>
          </div>
        </div>

        {/* Maintenance Info */}
        <div className="card">
          <h3 className="text-sm font-semibold text-gray-900 mb-3">Maintenance Status</h3>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-600">Filament Left</span>
              <span className={`text-sm font-medium ${filament_remaining < 50 ? 'text-red-600' : 'text-gray-900'}`}>
                {filament_remaining > 0 ? filament_remaining.toFixed(1) : '--'} m
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-600">Nozzle Runtime</span>
              <span className="text-sm font-medium text-gray-900">
                {device.nozzle_accumulated_time ? parseFloat(device.nozzle_accumulated_time).toFixed(1) : '--'} hrs
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-600">Service Interval</span>
              <span className="text-sm font-medium text-gray-900">
                {device.service_interval_hours || '--'} hrs
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* System Status */}
      <div className="card">
        <h3 className="text-lg font-semibold text-gray-900 mb-3">System Status</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm text-gray-600">Execution State</span>
              <span className={`px-2 py-1 rounded text-xs font-medium ${
                execution_state === 'ACTIVE' ? 'bg-green-100 text-green-800' :
                execution_state === 'FAULT' ? 'bg-red-100 text-red-800' :
                'bg-gray-100 text-gray-800'
              }`}>
                {execution_state}
              </span>
            </div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm text-gray-600">Controller Mode</span>
              <span className="text-sm font-medium text-gray-900">{device.controller_mode || 'N/A'}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-600">Condition Level</span>
              <span className={`px-2 py-1 rounded text-xs font-medium ${
                condition_level === 'NORMAL' ? 'bg-green-100 text-green-800' :
                condition_level === 'WARNING' ? 'bg-yellow-100 text-yellow-800' :
                'bg-red-100 text-red-800'
              }`}>
                {condition_level}
              </span>
            </div>
          </div>
          <div>
            <div className="bg-gray-50 rounded p-3">
              <p className="text-xs text-gray-500 mb-1">System Condition</p>
              <p className="text-sm text-gray-900">{device.condition_description || 'No description available'}</p>
              {device.condition_code && device.condition_code !== '0' && (
                <p className="text-xs text-gray-500 mt-2">Code: {device.condition_code}</p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Telemetry Charts */}
      <div className="card">
        <h2 className="text-xl font-semibold text-gray-900 mb-4">Real-time Telemetry</h2>
        
        {telemetryHistory.length > 0 ? (
          <div className="space-y-8">
            {/* Temperature Chart */}
            <div>
              <h3 className="text-sm font-medium text-gray-700 mb-2">Nozzle Temperature (°C)</h3>
              <ResponsiveContainer width="100%" height={200}>
                <LineChart data={telemetryHistory}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="time" tick={{ fontSize: 12 }} />
                  <YAxis domain={[235, 255]} />
                  <Tooltip />
                  <Line type="monotone" dataKey="temperature" stroke="#3b82f6" strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            </div>

            {/* OEE Chart */}
            <div>
              <h3 className="text-sm font-medium text-gray-700 mb-2">Overall Equipment Effectiveness (%)</h3>
              <ResponsiveContainer width="100%" height={200}>
                <LineChart data={telemetryHistory}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="time" tick={{ fontSize: 12 }} />
                  <YAxis domain={[70, 100]} />
                  <Tooltip />
                  <Line type="monotone" dataKey="efficiency" stroke="#10b981" strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        ) : (
          <p className="text-gray-500 text-center py-8">No telemetry data yet. Waiting for updates...</p>
        )}
      </div>

      {/* Scenario Controls */}
      <div className="card">
        <h2 className="text-xl font-semibold text-gray-900 mb-4">Scenario Simulation</h2>
        <p className="text-sm text-gray-600 mb-4">
          Trigger different operational scenarios to test the monitoring and alert system
        </p>
        
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {SCENARIOS.map(scenario => (
            <button
              key={scenario.id}
              onClick={() => handleScenarioChange(scenario.id)}
              disabled={sendingCommand}
              className={`btn ${
                scenario.color === 'green' ? 'btn-success' :
                scenario.color === 'yellow' ? 'btn-warning' :
                scenario.color === 'red' ? 'btn-danger' :
                'btn-primary'
              } ${sendingCommand ? 'opacity-50 cursor-not-allowed' : ''}`}
            >
              {sendingCommand ? 'Sending...' : scenario.label}
            </button>
          ))}
        </div>
        
        <p className="text-xs text-gray-500 mt-3">
          Note: Commands are sent via IoT Core. Device simulator must be running to receive commands.
        </p>
      </div>

      {/* Alert History */}
      <div className="card">
        <h2 className="text-xl font-semibold text-gray-900 mb-4">Alert History</h2>
        
        {alerts.length > 0 ? (
          <div className="space-y-2">
            {alerts.slice(0, 10).map(alert => (
              <div key={alert.alert_id} className="border rounded-lg p-3 hover:bg-gray-50">
                <div className="flex items-start justify-between">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <span className={`px-2 py-1 rounded text-xs font-medium ${
                        alert.severity === 'CRITICAL' ? 'bg-red-100 text-red-800' :
                        alert.severity === 'MEDIUM' ? 'bg-yellow-100 text-yellow-800' :
                        'bg-blue-100 text-blue-800'
                      }`}>
                        {alert.severity}
                      </span>
                      <span className="text-sm font-medium text-gray-900">{alert.type}</span>
                    </div>
                    <p className="text-sm text-gray-700">{alert.message}</p>
                    <p className="text-xs text-gray-500 mt-1">
                      {alert.timestamp && !isNaN(alert.timestamp) 
                        ? (() => {
                            const ts = parseInt(alert.timestamp);
                            // If timestamp is less than 10 billion, it's in seconds, not milliseconds
                            const dateValue = ts < 10000000000 ? ts * 1000 : ts;
                            return format(new Date(dateValue), 'PPpp');
                          })()
                        : 'No timestamp'}
                    </p>
                  </div>
                  <span className={`px-2 py-1 rounded text-xs ${
                    alert.status === 'ACTIVE' ? 'bg-orange-100 text-orange-800' :
                    'bg-gray-100 text-gray-800'
                  }`}>
                    {alert.status}
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-gray-500 text-center py-8">No alerts recorded yet</p>
        )}
      </div>

      {/* Chat Widget */}
      {isChatOpen && chatSession && (
        <ChatWidget
          isOpen={isChatOpen}
          onClose={() => setIsChatOpen(false)}
          chatSession={chatSession}
          deviceContext={{
            deviceId,
            operational_state: device.execution_state || 'UNKNOWN',
            location: {
              building: device.building_id || 'Unknown',
              floor: device.floor || 'N/A'
            },
            active_alerts: activeAlerts.length
          }}
        />
      )}
    </div>
  );
}

export default DeviceDetail;
