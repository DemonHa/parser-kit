// The environment lines scripts/sqlserver-oracle.mjs writes for the oracle
// test when it started the SQL Server containers itself: each server's URL,
// and SQLSERVER_ORACLE_SECURITY=1, which lets the objects check
// (packages/sql/test/sqlserver/oracle.test.ts, T8) create logins and databases
// on those throwaway containers. Servers someone started themselves never get
// the flag from here. A module of its own so oracle-runner.test.ts can read it
// without running the script.

/** The `NAME=value` lines for servers this script started, by their URL variables. */
export const startedEnv = (urls) => [
  ...Object.entries(urls).map(([name, url]) => `${name}=${url}`),
  "SQLSERVER_ORACLE_SECURITY=1",
];
