const { ok, fail } = require('../envelope');
const { createJob, getJob } = require('../verification/jobs');
const { runVerification } = require('../verification/pipeline');

async function getabi(params, { db }) {
  const address = (params.address || '').toLowerCase();
  if (!address) return fail('Error! Missing address');

  const contract = await db.collection('contracts').findOne({ address });
  if (!contract || !contract.verified || !contract.abi) {
    return fail('Contract source code not verified', 'Contract source code not verified');
  }

  return ok(JSON.stringify(contract.abi));
}

async function getsourcecode(params, { db }) {
  const address = (params.address || '').toLowerCase();
  if (!address) return fail('Error! Missing address');

  const contract = await db.collection('contracts').findOne({ address });
  if (!contract || !contract.verified) {
    // Return empty result like Etherscan does for unverified contracts
    return ok([{
      SourceCode: '',
      ABI: 'Contract source code not verified',
      ContractName: '',
      CompilerVersion: '',
      OptimizationUsed: '',
      Runs: '',
      ConstructorArguments: '',
      EVMVersion: 'Default',
      Library: '',
      LicenseType: '',
      Proxy: '0',
      Implementation: '',
      SwarmSource: '',
    }]);
  }

  // Format source code: if object with multiple files, use double-braced JSON
  let sourceCode;
  if (typeof contract.source === 'object' && contract.source !== null && !Array.isArray(contract.source)) {
    // Multi-file: Etherscan uses {{\n{sources:...}\n}} format
    const sources = {};
    for (const [path, content] of Object.entries(contract.source)) {
      sources[path] = { content };
    }
    sourceCode = '{{' + JSON.stringify({ sources }) + '}}';
  } else {
    sourceCode = contract.source || '';
  }

  return ok([{
    SourceCode: sourceCode,
    ABI: JSON.stringify(contract.abi),
    ContractName: contract.name || '',
    CompilerVersion: contract.compilerVersion || '',
    OptimizationUsed: contract.optimizationUsed ? '1' : '0',
    Runs: String(contract.optimizationRuns ?? 200),
    ConstructorArguments: contract.constructorArgs || '',
    EVMVersion: contract.evmVersion || 'Default',
    Library: '',
    LicenseType: '',
    Proxy: '0',
    Implementation: '',
    SwarmSource: '',
  }]);
}

async function verifysourcecode(params, ctx) {
  const address = (params.contractaddress || '').toLowerCase();
  if (!address) return fail('Error! Missing contractaddress');

  // Create async job
  const guid = createJob();

  // Run pipeline in background (don't await)
  runVerification(guid, params, ctx).catch(e => {
    console.error(`Verification error [${guid}]:`, e);
  });

  return ok(guid);
}

async function checkverifystatus(params) {
  const guid = params.guid;
  if (!guid) return fail('Error! Missing guid');

  const job = getJob(guid);
  if (!job) return fail('Error! Unknown guid');

  if (job.status.startsWith('Pass')) {
    return ok(job.status);
  } else if (job.status.startsWith('Fail')) {
    return fail(job.status);
  } else {
    // Still pending
    return ok(job.status);
  }
}

// Also handle checkproxyverification (some tools use this)
async function checkproxyverification(params) {
  return checkverifystatus(params);
}

module.exports = { getabi, getsourcecode, verifysourcecode, checkverifystatus, checkproxyverification };
