// -----------------------------------------------------------------------------
// Entry point: SDK wiring only. Every handler is registered BEFORE connect(),
// and delegates to the IsThereAnyDealApp (src/app.js).
//
// Environment variables provided by the Gladys supervisor, read by the SDK:
// GLADYS_HOST_API_URL, GLADYS_INTEGRATION_TOKEN, GLADYS_INTEGRATION_SELECTOR.
// -----------------------------------------------------------------------------

import { GladysIntegration, logger } from '@gladysassistant/integration-sdk';
import { IsThereAnyDealApp } from './src/app.js';
import { ACTIONS } from './src/constants.js';

const gladys = new GladysIntegration();
const app = new IsThereAnyDealApp({ gladys });

// --- Discovery: the games of the list, from /data (no call) ------------------------
gladys.onScanRequest(() => app.onScan());
gladys.onDeviceCreated((device) => app.onDeviceCreated(device));
// "Update" pressed in the Discovery tab (a new currency unit): its prices follow.
gladys.onDeviceUpdated((device) => app.onDeviceCreated(device));

// --- Configuration screen button ------------------------------------------------
gladys.onAction(ACTIONS.TEST, () => app.testConnection());

// --- Configuration changed by the user ----------------------------------------
gladys.onConfigUpdated(async (config) => {
  logger.info('Configuration updated: restarting');
  await app.start(config);
});

// --- Connection lifecycle ------------------------------------------------------
gladys.on('connected', () => app.onConnected());
gladys.on('disconnected', () => app.onDisconnected());
gladys.handleShutdown(() => app.stop());

logger.info('Starting the IsThereAnyDeal integration...');
gladys.connect().catch((err) => {
  logger.error('Initial connection failed', err?.message ?? err);
  process.exit(1);
});
