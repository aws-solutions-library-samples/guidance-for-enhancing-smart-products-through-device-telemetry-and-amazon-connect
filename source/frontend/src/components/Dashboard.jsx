import { useState, useEffect } from 'react';
import { RefreshCw, AlertCircle } from 'lucide-react';
import DeviceCard from './DeviceCard';
import PrinterIcon from './PrinterIcon';
import { apiService } from '../services/api';
import { DEVICES } from '../constants';

function Dashboard() {
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [lastUpdate, setLastUpdate] = useState(null);

  const loadDevices = async () => {
    try {
      setLoading(true);
      setError(null);
      
      // Fetch status for each device
      const devicePromises = DEVICES.map(async (deviceInfo) => {
        try {
          const status = await apiService.fetchDeviceStatus(deviceInfo.id);
          const alerts = await apiService.fetchDeviceAlerts(deviceInfo.id);
          
          // Ensure device_id is set (prefer from status, fallback to deviceInfo.id)
          const device_id = status?.device_id || deviceInfo.id;
          
          return {
            ...deviceInfo,
            ...status,
            device_id: device_id,  // Explicitly set device_id
            activeAlerts: alerts.filter(a => a.status === 'ACTIVE').length,
          };
        } catch (err) {
          console.error(`Error loading ${deviceInfo.id}:`, err);
          // Return deviceInfo with error state
          return {
            ...deviceInfo,
            device_id: deviceInfo.id,
            error: true,
            activeAlerts: 0
          };
        }
      });
      
      const devicesData = await Promise.all(devicePromises);
      setDevices(devicesData);
      setLastUpdate(new Date());
    } catch (err) {
      console.error('Error loading devices:', err);
      setError('Failed to load device data. Please check your configuration.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDevices();
    
    // Refresh every 30 seconds
    const interval = setInterval(loadDevices, 30000);
    return () => clearInterval(interval);
  }, []);

  const totalAlerts = devices.reduce((sum, device) => sum + (device.activeAlerts || 0), 0);
  const runningDevices = devices.filter(d => d.execution_state === 'ACTIVE').length;
  const criticalDevices = devices.filter(d => 
    d.execution_state === 'FAULT' || 
    d.execution_state === 'CRITICAL'
  ).length;

  return (
    <div className="space-y-6">
      {/* Stats Overview */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="card">
          <h3 className="text-sm font-medium text-gray-500 mb-2">Total Devices</h3>
          <p className="text-3xl font-bold text-gray-900">{devices.length}</p>
        </div>
        
        <div className="card">
          <h3 className="text-sm font-medium text-gray-500 mb-2">Running</h3>
          <p className="text-3xl font-bold text-green-600">{runningDevices}</p>
        </div>
        
        <div className="card">
          <h3 className="text-sm font-medium text-gray-500 mb-2">Critical</h3>
          <p className="text-3xl font-bold text-red-600">{criticalDevices}</p>
        </div>
        
        <div className="card">
          <h3 className="text-sm font-medium text-gray-500 mb-2">Active Alerts</h3>
          <p className="text-3xl font-bold text-yellow-600">{totalAlerts}</p>
        </div>
      </div>

      {/* Header with Refresh */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">Device Fleet</h2>
          <p className="text-sm text-gray-500 mt-1">
            {lastUpdate && `Last updated: ${lastUpdate.toLocaleTimeString()}`}
          </p>
        </div>
        
        <button
          onClick={loadDevices}
          disabled={loading}
          className="btn-primary flex items-center gap-2"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Error Message */}
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex items-start gap-3">
          <AlertCircle className="h-5 w-5 text-red-600 flex-shrink-0 mt-0.5" />
          <div>
            <h3 className="font-medium text-red-900">Error Loading Devices</h3>
            <p className="text-sm text-red-700 mt-1">{error}</p>
            <p className="text-xs text-red-600 mt-2">
              Make sure to update <code className="bg-red-100 px-1 rounded">src/config.js</code> with your API Gateway URL
            </p>
          </div>
        </div>
      )}

      {/* Device Cards */}
      {loading && devices.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {[1, 2].map(i => (
            <div key={i} className="card animate-pulse">
              <div className="h-64 bg-gray-200 rounded"></div>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {devices.map(device => (
            <DeviceCard key={device.device_id || device.id} device={device} />
          ))}
        </div>
      )}

      {/* Empty State */}
      {!loading && devices.length === 0 && !error && (
        <div className="text-center py-12">
          <div className="flex justify-center mb-4">
            <PrinterIcon width={80} height={80} />
          </div>
          <h3 className="text-lg font-medium text-gray-900 mb-2">No Devices Found</h3>
          <p className="text-gray-500">
            Make sure your device simulators are running and connected to AWS IoT Core
          </p>
        </div>
      )}
    </div>
  );
}

export default Dashboard;
