'use strict';

function bindClientAbandonment(req, res, controller) {
  if (!req || !res || !controller) {
    throw new Error('bindClientAbandonment requires request, response and controller');
  }

  const abort = () => {
    if (!controller.signal.aborted) controller.abort();
  };
  const onResponseClose = () => {
    if (!res.writableEnded) abort();
  };

  req.once('aborted', abort);
  res.once('close', onResponseClose);
  if (req.aborted) abort();

  return function unbindClientAbandonment() {
    req.removeListener('aborted', abort);
    res.removeListener('close', onResponseClose);
  };
}

module.exports = { bindClientAbandonment };
