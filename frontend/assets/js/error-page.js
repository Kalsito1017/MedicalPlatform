// Custom 404 page: apply the stored theme, mount the public-header switchers,
// and wire the shared About dialog. No API calls and no session data are
// involved.
import * as ui from './ui.js';

ui.onReady(() => {
  ui.mountHeaderSwitchers(document.querySelector('.error-header'), 'error-header__actions');
  ui.wireFooterDialogs();
});
