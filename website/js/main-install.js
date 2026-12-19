import { initAuthUI } from './auth-release-12.js?v=cookieBootstrap1';
import { initBillingUI } from './billing.js?v=8';

document.addEventListener('DOMContentLoaded', () => {
  initAuthUI();
  initBillingUI();
});
