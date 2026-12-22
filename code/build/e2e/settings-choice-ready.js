'use strict';
// Evaluated read-only in the shell. Consecutive Settings choices inside the
// menuAction duplicate-command window are discarded, even on different pages.
module.exports = () => lastAct !== 'settings' || Date.now() - lastActT >= 350;
