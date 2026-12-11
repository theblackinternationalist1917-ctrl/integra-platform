'use strict';
// Plan 06 stage 2: the link-graph tests, run again on a sealed vault.
process.env.VAULT_TEST_MODE = 'sealed';
require('./vaultLinks.test.js');
