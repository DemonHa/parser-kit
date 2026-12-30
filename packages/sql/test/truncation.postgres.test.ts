import { postgres } from "../src/postgres/index";
import { describeTruncation, paritySources } from "./truncation";

describeTruncation(
  "postgres",
  postgres,
  paritySources("./parity.ast.golden.json", "./parity.diagnostics.golden.json"),
  {
    stride: 4,
  },
);
