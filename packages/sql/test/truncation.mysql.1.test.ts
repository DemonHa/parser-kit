import { mysql } from "../src/mysql/index";
import { describeTruncation, paritySources } from "./truncation";

const sources = paritySources(
  "./parity.mysql.ast.golden.json",
  "./parity.mysql.diagnostics.golden.json",
  "./parity.mysql.script.golden.json",
);
describeTruncation("mysql", mysql, sources, { stride: 10, part: [0, 2] });
