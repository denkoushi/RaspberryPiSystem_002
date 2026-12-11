// Queue directory shared by the kiosk power route (writer) and the Pi5 power dispatcher (reader, outside the container).
export const POWER_ACTIONS_DIR = process.env.POWER_ACTIONS_DIR ?? '/app/power-actions';
