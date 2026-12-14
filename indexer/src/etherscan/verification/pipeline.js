/**
 * Async verification pipeline.
 * 1. Fetch on-chain runtime bytecode
 * 2. Fetch creation tx input
 * 3. Load correct solc version
 * 4. Compile
 * 5. Compare bytecodes
 * 6. Store verified source on match
 */

const { loadSolcVersion } = require('./solc-manager');
const { compareBytecodes } = require('./bytecode-compare');
const { updateJob } = require('./jobs');

async function runVerification(guid, params, { db, provider }) {
  try {
    updateJob(guid, 'Pending in queue');

    const addr = params.contractaddress.toLowerCase();

    // 1. Fetch on-chain runtime bytecode
    updateJob(guid, 'Fetching on-chain bytecode');
    const deployedCode = await provider.send('eth_getCode', [addr, 'latest']);
    if (!deployedCode || deployedCode === '0x') {
      updateJob(guid, 'Fail - No contract deployed at this address', Date.now());
      return;
    }

    // 2. Fetch creation tx input from addresses collection
    const addressDoc = await db.collection('addresses').findOne({ address: addr });
    let creationInput = null;
    if (addressDoc?.creationTx) {
      const creationTx = await db.collection('transactions').findOne({ hash: addressDoc.creationTx });
      if (creationTx) creationInput = creationTx.input;
    }

    // 3. Load solc
    updateJob(guid, 'Loading compiler');
    const compilerVersion = params.compilerversion || params.compilerVersion || '';
    let solcInstance;
    try {
      solcInstance = await loadSolcVersion(compilerVersion);
    } catch (e) {
      updateJob(guid, `Fail - Compiler version not found: ${compilerVersion}`, Date.now());
      return;
    }

    // 4. Build compiler input
    updateJob(guid, 'Compiling');
    const codeformat = (params.codeformat || 'solidity-single-file').toLowerCase();
    const sourceCode = params.sourceCode || params.sourcecode || params.sourceCode || '';
    const optimizationUsed = params.optimizationUsed || params.optimizationused || '0';
    const runs = parseInt(params.runs || '200');
    const evmVersion = params.evmversion || params.evmVersion || undefined;

    // Parse contract name: could be "path:Name" or just "Name"
    const rawName = params.contractname || params.contractName || '';
    let contractPath = '';
    let contractName = rawName;
    if (rawName.includes(':')) {
      const parts = rawName.split(':');
      contractPath = parts.slice(0, -1).join(':');
      contractName = parts[parts.length - 1];
    }

    let compilerInput;
    let sourceObj = {};

    if (codeformat === 'solidity-standard-json-input') {
      // Standard JSON input — sourceCode is the JSON itself
      try {
        compilerInput = typeof sourceCode === 'string' ? JSON.parse(sourceCode) : sourceCode;
        // Extract source files for storage
        if (compilerInput.sources) {
          for (const [filename, src] of Object.entries(compilerInput.sources)) {
            sourceObj[filename] = src.content || '';
          }
        }
      } catch (e) {
        updateJob(guid, `Fail - Invalid JSON input: ${e.message}`, Date.now());
        return;
      }
    } else {
      // Single-file mode: wrap in standard JSON
      const filename = contractPath || 'Contract.sol';
      sourceObj[filename] = sourceCode;

      compilerInput = {
        language: 'Solidity',
        sources: { [filename]: { content: sourceCode } },
        settings: {
          optimizer: {
            enabled: optimizationUsed === '1',
            runs: runs,
          },
          outputSelection: {
            '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode', 'evm.deployedBytecode.immutableReferences'] }
          }
        }
      };
      if (evmVersion) {
        compilerInput.settings.evmVersion = evmVersion;
      }
    }

    // Ensure outputSelection exists
    if (!compilerInput.settings) compilerInput.settings = {};
    if (!compilerInput.settings.outputSelection) {
      compilerInput.settings.outputSelection = {
        '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode', 'evm.deployedBytecode.immutableReferences'] }
      };
    }

    const output = JSON.parse(solcInstance.compile(JSON.stringify(compilerInput)));

    // Check for compilation errors
    const errors = (output.errors || []).filter(e => e.severity === 'error');
    if (errors.length > 0) {
      updateJob(guid, `Fail - Compilation error: ${errors[0].formattedMessage || errors[0].message}`, Date.now());
      return;
    }

    // 5. Find the target contract in output
    let compiledContract = null;
    let foundPath = '';
    let foundName = '';

    if (output.contracts) {
      for (const [filePath, contracts] of Object.entries(output.contracts)) {
        for (const [name, contract] of Object.entries(contracts)) {
          if (name === contractName) {
            compiledContract = contract;
            foundPath = filePath;
            foundName = name;
            break;
          }
        }
        if (compiledContract) break;
      }

      // If not found by exact name, try first contract
      if (!compiledContract) {
        for (const [filePath, contracts] of Object.entries(output.contracts)) {
          for (const [name, contract] of Object.entries(contracts)) {
            compiledContract = contract;
            foundPath = filePath;
            foundName = name;
            break;
          }
          if (compiledContract) break;
        }
      }
    }

    if (!compiledContract) {
      updateJob(guid, `Fail - Contract "${contractName}" not found in compilation output`, Date.now());
      return;
    }

    // 6. Compare bytecodes
    updateJob(guid, 'Comparing bytecodes');
    const compiledRuntime = '0x' + (compiledContract.evm?.deployedBytecode?.object || '');
    const immutableRefs = compiledContract.evm?.deployedBytecode?.immutableReferences || null;
    const result = compareBytecodes(deployedCode, compiledRuntime, immutableRefs);

    if (!result.match) {
      // Also try comparing creation bytecode if we have it
      if (creationInput) {
        const compiledCreation = '0x' + (compiledContract.evm?.bytecode?.object || '');
        // Constructor args: accept both misspellings
        const ctorArgs = params.constructorArguements || params.constructorArguments || params.constructorarguements || '';
        const compiledWithArgs = ctorArgs ? compiledCreation + ctorArgs.replace(/^0x/, '') : compiledCreation;
        const creationResult = compareBytecodes(creationInput, compiledWithArgs);
        if (!creationResult.match) {
          const detail = result.details || `onChainLen=${result.onChainLen}, compiledLen=${result.compiledLen}`;
          const norms = result.normalizations ? ` [${result.normalizations.join(', ')}]` : '';
          updateJob(guid, `Fail - Unable to verify. Bytecode mismatch: ${detail}${norms}`, Date.now());
          return;
        }
      } else {
        const detail = result.details || `onChainLen=${result.onChainLen}, compiledLen=${result.compiledLen}`;
        const norms = result.normalizations ? ` [${result.normalizations.join(', ')}]` : '';
        updateJob(guid, `Fail - Unable to verify. Bytecode mismatch: ${detail}${norms}`, Date.now());
        return;
      }
    }

    // 7. Store verified contract
    const ctorArgs = params.constructorArguements || params.constructorArguments || params.constructorarguements || '';
    await db.collection('contracts').updateOne(
      { address: addr },
      {
        $set: {
          address: addr,
          verified: true,
          name: foundName,
          abi: compiledContract.abi,
          source: sourceObj,
          compilerVersion,
          optimizationUsed: optimizationUsed === '1',
          optimizationRuns: runs,
          evmVersion: evmVersion || 'default',
          constructorArgs: ctorArgs,
          standardJsonInput: codeformat === 'solidity-standard-json-input' ? compilerInput : undefined,
          verifiedAt: new Date(),
        }
      },
      { upsert: true }
    );

    updateJob(guid, 'Pass - Verified', Date.now());
  } catch (e) {
    console.error(`Verification pipeline error [${guid}]:`, e);
    updateJob(guid, `Fail - ${e.message}`, Date.now());
  }
}

module.exports = { runVerification };
