// Static application constants — not environment-dependent.
// Runtime/infrastructure values come from import.meta.env.VITE_* (written to .env.production by CodeBuild).

export const DEVICES = [
  { id: 'FDM-PRNT-001', name: 'FDM 3D Printer 001', building: 'BUILDING-A', floor: 2, zone: 'Zone-A' },
  { id: 'FDM-PRNT-002', name: 'FDM 3D Printer 002', building: 'BUILDING-A', floor: 3, zone: 'Zone-B' },
];

export const SCENARIOS = [
  { id: 'normal',      label: 'Normal Operation',        color: 'green'  },
  { id: 'degradation', label: 'Performance Degradation', color: 'yellow' },
  { id: 'critical',    label: 'Critical Failure',        color: 'red'    },
  { id: 'recovery',    label: 'Recovery',                color: 'blue'   },
];
