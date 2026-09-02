// Server-side view of the browser link-URL guard. Re-exported rather than
// reimplemented so the scheme allow-list cannot drift between the sanitiser
// that stores a URL and the renderer that interpolates it into an href.
module.exports = require('../public/utils/linkUrl');
