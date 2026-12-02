process.env.DANCEDECK_DESKTOP = '1';
process.resourcesPath = require('node:path').join(__dirname, '..');
console.log = (...args) => console.error(...args);
process.on('uncaughtException', error => { console.error(error); process.exit(1); });
process.on('unhandledRejection', error => { console.error(error); process.exit(1); });
require('./main');
