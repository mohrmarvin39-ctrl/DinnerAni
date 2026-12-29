const { workerData: w, parentPort } = require('worker_threads');
const { createExtractorFromFile } = require('node-unrar-js');
(async () => {
  const ex = await createExtractorFromFile({ filepath: w.file, targetPath: w.dir, password: w.password || undefined });
  [...ex.extract().files];
  parentPort.postMessage('ok');
})();
