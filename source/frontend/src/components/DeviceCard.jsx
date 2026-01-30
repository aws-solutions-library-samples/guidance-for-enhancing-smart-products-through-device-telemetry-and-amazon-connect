import { useNavigate } from 'react-router-dom';
import { 
  Thermometer, 
  Activity, 
  AlertTriangle, 
  TrendingDown,
  MapPin,
  Clock
} from 'lucide-react';
import { format } from 'date-fns';
import PrinterIcon from './PrinterIcon';

function DeviceCard({ device }) {
  const navigate = useNavigate();
  
  if (!device) {
    return (
      <div className="card animate-pulse">
        <div className="h-48 bg-gray-200 rounded"></div>
      </div>
    );
  }

  const getStatusColor = (executionState) => {
    if (!executionState) return 'gray';
    const state = executionState.toUpperCase();
    if (state === 'ACTIVE') return 'green';
    if (state === 'WARNING') return 'yellow';
    if (state === 'FAULT' || state === 'CRITICAL') return 'red';
    return 'gray';
  };

  const getStatusClass = (executionState) => {
    const color = getStatusColor(executionState);
    return `status-${color === 'yellow' ? 'degraded' : color === 'red' ? 'critical' : color === 'green' ? 'running' : 'stopped'}`;
  };

  // Parse values directly from flat API response structure
  const nozzle_temp = parseFloat(device.nozzle_temp);
  const bed_temp = parseFloat(device.bed_temp);
  const chamber_temp = parseFloat(device.chamber_temp);
  const vibration = parseFloat(device.vibration);
  const extruder_load_pct = parseInt(device.extruder_load_pct);
  const filament_remaining = parseFloat(device.filament_remaining);
  
  // OEE calculation from flat structure
  const availability = parseFloat(device.availability) || 0;
  const performance = parseFloat(device.performance) || 0;
  const quality = parseFloat(device.quality) || 0;
  const oee_total = availability * performance * quality;
  
  const execution_state = device.execution_state || 'UNKNOWN';
  const building_id = device.building_id || 'Unknown';
  const floor = device.floor || 'N/A';
  const zone = device.zone || 'N/A';
  const firmware_version = device.firmware_version || 'Unknown';
  const activeAlerts = device.activeAlerts || 0;
  const last_update = parseInt(device.last_update);

  return (
    <div 
      className="card hover:shadow-lg transition-shadow cursor-pointer"
      onClick={() => navigate(`/device/${device.device_id}`)}
    >
      {/* Header */}
      <div className="flex items-start justify-between mb-4">
        <div>
          <h3 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
            <PrinterIcon width={32} height={32} />
            {device.device_id}
          </h3>
          <p className="text-sm text-gray-500 flex items-center gap-1 mt-1">
            <MapPin className="h-3 w-3" />
            {building_id} - Floor {floor}, {zone}
          </p>
        </div>
        <span className={getStatusClass(execution_state)}>
          {execution_state}
        </span>
      </div>

      {/* Metrics Grid */}
      <div className="grid grid-cols-2 gap-4 mb-4">
        <div className="bg-blue-50 rounded-lg p-3">
          <div className="flex items-center gap-2 text-blue-700 mb-1">
            <Thermometer className="h-4 w-4" />
            <span className="text-xs font-medium">Nozzle Temp</span>
          </div>
          <p className="text-2xl font-bold text-blue-900">
            {!isNaN(nozzle_temp) ? nozzle_temp.toFixed(1) : '--'}°C
          </p>
          <p className="text-xs text-blue-600 mt-1">
            Bed: {!isNaN(bed_temp) ? bed_temp.toFixed(1) : '--'}°C
          </p>
        </div>

        <div className="bg-green-50 rounded-lg p-3">
          <div className="flex items-center gap-2 text-green-700 mb-1">
            <Activity className="h-4 w-4" />
            <span className="text-xs font-medium">OEE</span>
          </div>
          <p className="text-2xl font-bold text-green-900">
            {!isNaN(oee_total) && oee_total > 0 ? (oee_total * 100).toFixed(0) : '--'}%
          </p>
          <p className="text-xs text-green-600 mt-1">
            Vibration: {!isNaN(vibration) ? vibration.toFixed(3) : '--'}G
          </p>
        </div>
      </div>

      {/* Extruder Load */}
      <div className="bg-gray-50 rounded-lg p-3 mb-4">
        <div className="flex items-center justify-between">
          <span className="text-sm text-gray-600">Extruder Load</span>
          <span className="text-lg font-semibold text-gray-900">
            {!isNaN(extruder_load_pct) ? extruder_load_pct : '--'}%
          </span>
        </div>
        <div className="flex items-center justify-between mt-2">
          <span className="text-xs text-gray-500">Filament Remaining</span>
          <span className="text-sm font-medium text-gray-700">
            {!isNaN(filament_remaining) ? filament_remaining.toFixed(1) : '--'}m
          </span>
        </div>
      </div>

      {/* Alerts & Warnings */}
      {(activeAlerts > 0 || device.condition_level !== 'NORMAL') && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3 mb-4">
          <div className="flex items-center gap-2 text-red-700 mb-2">
            <AlertTriangle className="h-4 w-4" />
            <span className="text-sm font-medium">
              {activeAlerts > 0 ? `${activeAlerts} Active Alert${activeAlerts !== 1 ? 's' : ''}` : device.condition_level}
            </span>
          </div>
          {device.condition_code && device.condition_code !== '0' && (
            <div className="flex flex-wrap gap-1">
              <span className="text-xs bg-red-100 text-red-800 px-2 py-1 rounded">
                Code: {device.condition_code}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Last Update */}
      <div className="flex items-center justify-between text-xs text-gray-500 pt-3 border-t">
        <div className="flex items-center gap-1">
          <Clock className="h-3 w-3" />
          <span>
            Last update: {!isNaN(last_update) && last_update > 0
              ? format(new Date(last_update), 'HH:mm:ss')
              : 'Never'}
          </span>
        </div>
        <span className="text-blue-600 font-medium hover:text-blue-700">
          View Details →
        </span>
      </div>
    </div>
  );
}

export default DeviceCard;
