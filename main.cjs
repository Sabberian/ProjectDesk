if(process.env.PROJECT_DESK_TEST_IN_PROCESS==='1'||process.argv.includes('--service'))require('./engine.cjs');else require('./desktop.cjs');
