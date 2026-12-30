import { sqlite } from "../src/sqlite/index";
import { describeTruncation, paritySources } from "./truncation";

const sources = paritySources("./parity.sqlite.ast.golden.json", "./parity.sqlite.diagnostics.golden.json");
describeTruncation("sqlite", sqlite, sources, { stride: 8, part: [1, 2] });
