import { sqlserver } from "../src/sqlserver/index";
import { describeTruncation, paritySources } from "./truncation";

const sources = paritySources("./parity.sqlserver.ast.golden.json", "./parity.sqlserver.diagnostics.golden.json");
describeTruncation("sqlserver", sqlserver, sources, { stride: 12, part: [2, 3] });
