// The shared DBML corpus. Several consumers need the exact same documents, so
// they live here rather than in any one of them:
//
//   - `parity.test.ts` pins a byte-exact AST golden (spans included) for every
//     `CORPUS` entry, and a byte-exact `diagnose()` golden for every `CORPUS`
//     and `MALFORMED` entry, so a change that moves what these documents parse
//     to is a test failure.
//   - The differential test against `@dbml/core` and the benchmarks can feed
//     the same documents to both parsers.
//
// Every entry has a unique `name`; the goldens key on it, so renaming an entry
// moves the goldens. Add new entries next to their category and regenerate with
// `pnpm test -- -u` (see `parity.test.ts`).
//
// The documents are written from scratch. Some cover the same cases as an
// older DBML parser's golden suite (program, table names, column settings,
// defaults, notes, type lengths, header colours, indexes, enums, refs, the
// project, records and full examples); only the inputs are shared, not the
// expected output.

export type Sample = {
  /** Unique within `CORPUS` and `MALFORMED` together. */
  name: string;
  category: string;
  dbml: string;
};

/** Joins lines with CRLF, for the documents that pin `\r\n` handling. */
const crlf = (...lines: string[]) => lines.join("\r\n");

/**
 * Prepends the tables a ref-only document points at, so `@dbml/core` can
 * resolve every endpoint: each `"schema.table"` or `"table"` gets the columns
 * listed after it.
 */
const withTables = (tables: Record<string, string[]>, body: string) =>
  `${Object.entries(tables)
    .map(([name, columns]) => `Table ${name} {\n${columns.map((column) => `  ${column} int\n`).join("")}}\n`)
    .join("\n")}\n${body}`;

/** Valid DBML: `dbml.parse` must accept every entry. */
export const CORPUS: Sample[] = [
  // --- program ---
  { category: "program", name: "empty script", dbml: "" },
  { category: "program", name: "newlines only", dbml: "\n\n\n" },
  {
    category: "program",
    name: "whitespace and comments only",
    dbml: "  // nothing here\n\t/* still\n nothing */\n  \n",
  },

  // --- project ---
  {
    category: "project",
    name: "project with database_type and note",
    dbml: `Project ecommerce {
  database_type: 'PostgreSQL'
  Note: 'Schema for the online store'
}
`,
  },
  {
    category: "project",
    name: "project with block note and custom properties",
    dbml: `Project "Billing Service" {
  database_type: 'MySQL'
  owner: 'payments-team'
  version: "2.3"
  Note {
    '''
    # Billing

    Holds **invoices**, payments and refunds.
    '''
  }
}
`,
  },
  { category: "project", name: "project without a name", dbml: "Project {\n  database_type: 'SQLite'\n}\n" },

  // --- table names ---
  { category: "table-names", name: "table basic", dbml: "Table users {\n  id integer\n  name varchar\n}\n" },
  { category: "table-names", name: "table with schema name", dbml: "Table auth.users {\n  id integer\n}\n" },
  { category: "table-names", name: "table with alias", dbml: "Table users as U {\n  id integer\n}\n" },
  {
    category: "table-names",
    name: "table with quoted name",
    dbml: 'Table "order items" {\n  "order id" integer\n}\n',
  },
  {
    category: "table-names",
    name: "table with quoted schema and alias",
    dbml: 'Table "sales data"."order items" as "OI" {\n  id integer\n}\n',
  },
  {
    category: "table-names",
    name: "table with quoted schema name",
    dbml: 'Table "my schema".accounts {\n  id integer\n}\n',
  },
  {
    category: "table-names",
    name: "table with quoted column name and type",
    dbml: 'Table measurements {\n  "taken at" "timestamp with time zone"\n  "value (raw)" "double precision"\n}\n',
  },
  {
    category: "table-names",
    name: "table keyword in any case",
    dbml: "TABLE a {\n  id int\n}\ntable b {\n  id int\n}\n",
  },
  { category: "table-names", name: "single-line table body", dbml: "Table tags { id int }\n" },
  {
    category: "table-names",
    name: "single-line blocks",
    dbml: "enum e { a }\nTable u {\n  id int\n  indexes { id }\n  checks { `id > 0` }\n  Note { 'x' }\n}\n",
  },

  // --- column types ---
  {
    category: "types",
    name: "all column type forms",
    dbml: `Table type_zoo {
  a int
  b varchar(255)
  c decimal(10, 2)
  d "double precision"
  e int[]
  f text[][]
  g int[3]
  h public.mood
  i "timestamp with time zone"
  j bit(1)
  k numeric(5,-2)
  l char(1)[]
}
`,
  },
  { category: "types", name: "type length single", dbml: "Table t {\n  code varchar(32)\n}\n" },
  { category: "types", name: "type length multiple", dbml: "Table t {\n  price decimal(12, 4)\n}\n" },
  { category: "types", name: "empty type args", dbml: "Table t {\n  c varchar()\n}\n" },
  {
    category: "types",
    name: "type args with strings and names",
    dbml: "Table t {\n  pos geometry(point, 4326)\n  label enum_like('a', 'b')\n}\n",
  },

  // --- column settings ---
  {
    category: "column-settings",
    name: "pk and not null",
    dbml: "Table users {\n  id integer [pk, not null]\n  email varchar [not null, unique]\n}\n",
  },
  {
    category: "column-settings",
    name: "all column settings",
    dbml: `Table accounts {
  id integer [primary key, increment]
  email varchar(320) [unique, not null, note: 'login address']
  nickname varchar [null]
  status account_status [default: 'active']
  referrer_id integer [ref: > accounts.id]
  owner_id integer [ref: - users.id, not null]
  balance decimal(12, 2) [default: 0, check: \`balance >= 0\`, check: \`balance < 1000000\`]
  region varchar [pii: false, owner: 'data-team', source system: 'crm', weight: 3, accent: #fff, x: none]
}

Table users {
  id integer [pk]
}
`,
  },
  { category: "column-settings", name: "empty settings list", dbml: "Table t {\n  id int []\n}\n" },
  {
    category: "column-settings",
    name: "bare pk and unique after the type",
    dbml: "Table t {\n  id int pk\n  code text unique\n  ref_id int pk unique [note: 'both']\n}\n",
  },
  {
    category: "column-settings",
    name: "settings list spanning lines",
    dbml: `Table invoices {
  id int [
    pk,
    increment,
    note: 'surrogate key'
  ]
  total decimal [not null,
                 default: 0]
}
`,
  },
  {
    category: "column-settings",
    name: "column settings in any case",
    dbml: "Table t {\n  id int [PK, Not Null, UNIQUE, Increment]\n  x int [NOTE: 'n', Default: 1]\n}\n",
  },

  // --- defaults ---
  {
    category: "defaults",
    name: "default values of every kind",
    dbml: `Table defaults {
  s varchar [default: 'unknown']
  dq varchar [default: "double quoted"]
  n int [default: 42]
  f float [default: 3.14]
  neg int [default: -1]
  negf float [default: -0.5]
  exp float [default: 1.5e-3]
  t boolean [default: true]
  fa boolean [default: false]
  nu int [default: null]
  ex timestamp [default: \`now()\`]
  en status [default: status.active]
  sen billing.status [default: billing.status.active]
}

enum status {
  active
}

enum billing.status {
  active
}
`,
  },
  { category: "defaults", name: "default string", dbml: "Table t {\n  c text [default: 'n/a']\n}\n" },
  { category: "defaults", name: "default number", dbml: "Table t {\n  c int [default: 10]\n}\n" },
  { category: "defaults", name: "default float", dbml: "Table t {\n  c float [default: 10.25]\n}\n" },
  { category: "defaults", name: "default negative number", dbml: "Table t {\n  c int [default: -10]\n}\n" },
  { category: "defaults", name: "default negative float", dbml: "Table t {\n  c float [default: -10.25]\n}\n" },
  { category: "defaults", name: "default true", dbml: "Table t {\n  c bool [default: true]\n}\n" },
  { category: "defaults", name: "default false", dbml: "Table t {\n  c bool [default: false]\n}\n" },
  { category: "defaults", name: "default null", dbml: "Table t {\n  c int [default: null]\n}\n" },
  {
    category: "defaults",
    name: "default null with not null",
    dbml: "Table t {\n  c int [default: null, not null]\n}\n",
  },
  {
    category: "defaults",
    name: "default expression",
    dbml: "Table t {\n  c timestamp [default: `now() at time zone 'utc'`]\n}\n",
  },

  // --- ref, note and check settings ---
  {
    category: "column-settings",
    name: "ref setting valid",
    dbml: "Table users {\n  id int [pk]\n}\n\nTable posts {\n  author_id int [ref: > users.id]\n}\n",
  },
  {
    category: "column-settings",
    name: "ref setting every relation",
    dbml: `Table t {
  a int [ref: > x.id]
  b int [ref: < x.id]
  c int [ref: - x.id]
  d int [ref: <> x.id]
  e int [ref: > s.x.id]
  f int [ref: >? x.id]
  g int [ref: > y.id, ref: - z.id]
}

Table x {
  id int
}

Table y {
  id int
}

Table z {
  id int
}

Table s.x {
  id int
}
`,
  },
  { category: "column-settings", name: "note setting valid", dbml: "Table t {\n  c int [note: 'counts things']\n}\n" },
  {
    category: "column-settings",
    name: "check setting expression",
    dbml: "Table t {\n  age int [check: `age >= 18`]\n}\n",
  },

  // --- table notes ---
  {
    category: "notes",
    name: "table note double-quoted string",
    dbml: 'Table t {\n  id int\n  Note: "stores things"\n}\n',
  },
  { category: "notes", name: "table note string", dbml: "Table t {\n  id int\n  Note: 'stores things'\n}\n" },
  {
    category: "notes",
    name: "table note multiline string",
    dbml: `Table t {
  id int
  Note: '''
    Stores things.
      Indented line.

    Last line.
  '''
}
`,
  },
  {
    category: "notes",
    name: "table note block form",
    dbml: "Table t {\n  id int\n  note {\n    'block note'\n  }\n}\n",
  },
  {
    category: "notes",
    name: "string escapes",
    dbml: "Table t {\n  id int [note: 'it\\'s \\\"quoted\\\"\\ttab\\nnewline \\u00e9 back\\\\slash']\n}\n",
  },

  // --- table settings ---
  { category: "table-settings", name: "headercolor short hex", dbml: "Table t [headercolor: #3a5] {\n  id int\n}\n" },
  { category: "table-settings", name: "headercolor long hex", dbml: "Table t [headercolor: #3498DB] {\n  id int\n}\n" },
  {
    category: "table-settings",
    name: "every table setting",
    dbml: "Table audit.events as E [headercolor: #ff8800, note: 'append-only', retention: '90 days', weight: 2] {\n  id bigint [pk]\n}\n",
  },

  // --- refs ---
  {
    category: "refs",
    name: "ref short form",
    dbml: withTables({ users: ["id"], posts: ["user_id"] }, "Ref: posts.user_id > users.id\n"),
  },
  {
    category: "refs",
    name: "ref short form named",
    dbml: withTables({ users: ["id"], posts: ["user_id"] }, "Ref fk_posts_user: posts.user_id > users.id\n"),
  },
  {
    category: "refs",
    name: "ref long form",
    dbml: withTables(
      { customers: ["id"], orders: ["customer_id"] },
      "Ref fk_orders_customer {\n  orders.customer_id > customers.id [delete: cascade, update: no action]\n}\n",
    ),
  },
  {
    category: "refs",
    name: "ref long form unnamed",
    dbml: withTables({ a: ["b"], c: ["d"] }, "Ref {\n  a.b - c.d\n}\n"),
  },
  {
    category: "refs",
    name: "ref every relation",
    dbml: withTables(
      { a: ["w", "x", "y", "z"], b: ["w", "x", "y", "z"] },
      "Ref: a.w < b.w\nRef: a.x > b.x\nRef: a.y - b.y\nRef: a.z <> b.z\n",
    ),
  },
  {
    category: "refs",
    name: "ref optional sides",
    dbml: withTables(
      { a: ["p", "q", "r", "s", "t", "v", "w", "x", "y"], b: ["p", "q", "r", "s", "t", "v", "w", "x", "y"] },
      [
        "Ref: a.p >? b.p",
        "Ref: a.q ?> b.q",
        "Ref: a.r <? b.r",
        "Ref: a.s ?< b.s",
        "Ref: a.t -? b.t",
        "Ref: a.v ?- b.v",
        "Ref: a.w ?<>? b.w",
        "Ref: a.x <>? b.x",
        "Ref: a.y ?<> b.y",
        "",
      ].join("\n"),
    ),
  },
  {
    category: "refs",
    name: "ref composite",
    dbml: withTables(
      { order_items: ["order_id", "product_id"], stock: ["order_id", "product_id"] },
      "Ref: order_items.(order_id, product_id) > stock.(order_id, product_id)\n",
    ),
  },
  {
    category: "refs",
    name: "ref with schema names",
    dbml: withTables(
      { "sales.orders": ["customer_id"], "crm.customers": ["id"] },
      "Ref: sales.orders.customer_id > crm.customers.id\n",
    ),
  },
  {
    category: "refs",
    name: "ref with quoted schema names",
    dbml: withTables(
      { '"sales data"."order items"': ['"order id"'], '"sales data".orders': ["id"] },
      'Ref: "sales data"."order items"."order id" > "sales data".orders.id\n',
    ),
  },
  {
    category: "refs",
    name: "ref every setting",
    dbml: withTables(
      { a: ["w", "x", "y", "z"], b: ["w", "x", "y", "z"] },
      `Ref: a.w > b.w [delete: set null, update: set default]
Ref: a.x > b.x [delete: restrict, update: cascade, color: #79AD51]
Ref: a.y > b.y [inactive, note: 'legacy link']
Ref: a.z > b.z [delete: no action, owner: 'ops', weight: 2]
`,
    ),
  },
  {
    category: "refs",
    name: "ref without spaces around the relation",
    dbml: withTables({ a: ["b", "c"], c: ["d", "e"] }, "Ref: a.b>c.d\nRef: a.c<>c.e\n"),
  },

  // --- enums ---
  {
    category: "enums",
    name: "enum basic",
    dbml: "enum job_status {\n  created\n  running\n  done\n  failure\n}\n",
  },
  {
    category: "enums",
    name: "enum with schema and alias",
    dbml: "Enum v2.job_status as JobStatus {\n  queued\n  started\n}\n",
  },
  {
    category: "enums",
    name: "enum with quoted names",
    dbml: 'enum "grade level" {\n  "A+"\n  "A"\n  "not graded"\n}\n',
  },
  {
    category: "enums",
    name: "enum with value settings",
    dbml: `enum order_status {
  pending [note: 'waiting for payment']
  paid [note: '''
    Payment captured.
  ''']
  shipped
}
`,
  },
  {
    category: "enums",
    name: "enum used as a column type",
    dbml: "enum s.mood {\n  happy\n  sad\n}\n\nTable people {\n  id int\n  mood s.mood [default: s.mood.happy]\n}\n",
  },

  // --- indexes ---
  {
    category: "indexes",
    name: "indexes plain and composite",
    dbml: `Table bookings {
  id int
  country varchar
  booking_date date
  created_at timestamp

  indexes {
    created_at
    (id, country)
    (country, booking_date)
  }
}
`,
  },
  {
    category: "indexes",
    name: "indexes with settings",
    dbml: `Table bookings {
  id int
  country varchar

  indexes {
    id [pk]
    country [unique]
    (id, country) [unique, note: '''
      one per country,
        kept as written
    ''']
  }
}
`,
  },
  {
    category: "indexes",
    name: "indexes with name and type settings",
    dbml: `Table bookings {
  id int
  country varchar
  booking_date date

  indexes {
    booking_date [name: 'idx_booking_date', type: btree]
    country [type: hash]
    (country, booking_date) [name: 'country_date', unique, type: btree]
  }
}
`,
  },
  {
    category: "indexes",
    name: "indexes with expressions",
    dbml: `Table users {
  id int
  email varchar

  indexes {
    \`lower(email)\` [unique]
    (\`id*3\`, id)
    (\`date_trunc('day', created_at)\`, email)
  }
}
`,
  },
  {
    category: "indexes",
    name: "indexes with sort order",
    dbml: "Table t {\n  a int\n  b int\n  indexes {\n    (a [asc], b [desc])\n    a[desc]\n  }\n}\n",
  },

  // --- checks ---
  {
    category: "checks",
    name: "checks block",
    dbml: `Table products {
  id int
  price decimal
  discount decimal

  checks {
    \`price > 0\`
    \`discount between 0 and price\` [name: 'chk_discount']
  }
}
`,
  },

  // --- table groups ---
  {
    category: "groups",
    name: "table group with settings and note",
    dbml: withTables(
      { invoices: ["id"], payments: ["id"], "finance.refunds": ["id"] },
      `TableGroup billing [color: #345, note: 'money things', owner: 'finance', n: 2] {
  invoices
  payments
  finance.refunds
  Note {
    '''
    Everything that
    touches money
    '''
  }
}
`,
    ),
  },
  {
    category: "groups",
    name: "table group basic",
    dbml: withTables({ users: ["id"], accounts: ["id"] }, "TableGroup core {\n  users\n  accounts\n}\n"),
  },

  // --- sticky notes ---
  {
    category: "sticky-notes",
    name: "sticky note",
    dbml: "Note onboarding {\n  'Start reading from the users table'\n}\n",
  },
  {
    category: "sticky-notes",
    name: "sticky note with settings and multiline text",
    dbml: `Note design_notes [color: #ffcc00, owner: 'design'] {
  '''
  - users own accounts
  - accounts own orders
  '''
}
`,
  },

  {
    category: "sticky-notes",
    name: "sticky note with a schema-qualified name",
    dbml: "Note docs.readme {\n  'Lives in the docs schema'\n}\n",
  },

  {
    category: "sticky-notes",
    name: "sticky note with color none",
    dbml: "Note n [color: none] {\n  'no colour'\n}\n",
  },

  // --- partials ---
  {
    category: "partials",
    name: "table partial with injection",
    dbml: `TablePartial base_template [headercolor: #aabbcc, note: 'shared columns'] {
  id int [pk, not null]
  created_at timestamp [default: \`now()\`]
  updated_at timestamp
  indexes {
    created_at
  }
  checks {
    \`id > 0\`
  }
  Note {
    'partial note'
  }
}

TablePartial soft_delete {
  deleted_at timestamp [null]
}

Table users {
  ~base_template
  name varchar
  ~soft_delete
  Note: 'users inherit the shared columns'
}
`,
  },

  // --- records ---
  {
    category: "records",
    name: "records with mixed value types",
    dbml: `enum user_status {
  active
  banned
}

Table users {
  id int [pk]
  name varchar
  score float
  active bool
  status user_status
  joined timestamp
}

records users(id, name, score, active, status, joined) {
  1, 'Alice', 9.5, true, user_status.active, \`now()\`
  2, 'Bob', -1, false, null, '2024-01-01'
  3, "Carol", 1e3, true, user_status.banned,
  4, , 0, false, user_status.active, null
}
`,
  },
  {
    category: "records",
    name: "records inside a table",
    dbml: `Table countries {
  code char(2) [pk]
  name varchar

  records (code, name) {
    'NO', 'Norway'
    'JP', 'Japan'
  }
}
`,
  },
  {
    category: "records",
    name: "records with example setting and no column list",
    dbml: "Table t {\n  a int\n  b text\n  records {\n    1, 'one'\n  }\n}\nTable s.t {\n  a int\n}\nrecords s.t(a) [example] {\n  1\n  2\n}\n",
  },

  {
    category: "records",
    name: "records row continued on the next line",
    dbml: "Table t {\n  a int\n  b int\n}\nrecords t(a, b) {\n  1\n  , 2\n  3, 4\n}\n",
  },

  {
    category: "records",
    name: "records with an empty column list and in-table settings",
    dbml: "Table t {\n  a int\n  records (a) [example] {\n    1\n  }\n}\nTable u {\n  a int\n}\nrecords u() {\n}\n",
  },

  // --- comments, layout, lexical ---
  {
    category: "lexical",
    name: "comments everywhere",
    dbml: `// leading comment
/* block
   comment */
Table /* inline */ users // trailing
{
  // comment line in a body
  id int /* after type */ [pk] // after settings
  /* between columns */
  name varchar [
    // inside a settings list
    not null
  ]
}
Table posts {
  user_id int
}
Ref: users.id /* mid ref */ < posts.user_id // trailing
`,
  },
  {
    category: "lexical",
    name: "comments in every block",
    dbml: `Project p { // after the brace
  /* before a property */ database_type: 'PostgreSQL' // after a property
  Note: 'n' /* after a note */
}
enum e { // enum
  a // value
  /* between values */
  b [note: 'x'] // after settings
}
TablePartial base { // partial
  id int // column
}
Table t { // table
  ~base // injection
  a int
  indexes { // indexes
    a // index column
    /* between entries */ (id, a) [unique] // after settings
  }
  checks { // checks
    \`a > 0\` // check
  }
  records (id, a) { // records
    1, 2 // row
    /* between rows */
    3, /* mid row */ 4
  }
}
Ref r { // long-form ref
  t.a > t.id // relationship
}
TableGroup g { // group
  t // member
  Note: 'g' // note
}
Note sticky { // sticky
  'text' // after the text
}
`,
  },
  {
    category: "lexical",
    name: "headers and refs across lines",
    dbml: `Table users
  as U [note: 'x']
{
  id int
}

Enum
  e
  as E
  {
  a
}

Table posts {
  a int
  b int
  c int
  d int
}

Ref: posts.a
  > U.id
Ref: posts.b >
  U.id
Ref {
  posts.c >
  U.id
}
Ref
  r: posts.d > U.id
`,
  },
  {
    category: "lexical",
    name: "blank lines between table rows",
    dbml: "Table t {\n\n  id int\n\n\n  name text\n\n}\n",
  },
  {
    category: "lexical",
    name: "blank line before indexes block",
    dbml: "Table t {\n  id int\n  name text\n\n  indexes {\n    name\n  }\n}\n",
  },
  {
    category: "lexical",
    name: "crlf line endings",
    dbml: crlf(
      "Project p {",
      "  database_type: 'PostgreSQL'",
      "}",
      "",
      "Table users {",
      "  id int [pk]",
      "  bio text [note: '''",
      "    multi",
      "    line''']",
      "  indexes {",
      "    (id, bio)",
      "  }",
      "}",
      "",
      "Table posts {",
      "  user_id int",
      "}",
      "",
      "Ref: posts.user_id > users.id",
      "",
    ),
  },
  {
    category: "lexical",
    name: "crlf with comments, enums, records and block notes",
    dbml: crlf(
      "// header comment",
      "enum state { // states",
      "  on",
      "  off",
      "}",
      "/* block",
      "   comment */",
      "Table t {",
      "  id int [pk]",
      "  s state",
      "  Note {",
      "    '''",
      "    hi",
      "    '''",
      "  }",
      "}",
      "records t(id, s) {",
      "  1, state.on",
      "  2, state.off",
      "}",
      "",
    ),
  },
  {
    category: "lexical",
    name: "unicode names and strings",
    dbml: `Table bảng_người_dùng as 用户 {
  mã int [pk, note: 'khóa chính — primary key']
  名前 varchar [note: '名前は必須です 😀']
  "prénom" text
}

enum 状態 {
  有効
  "無効 ✗"
}
`,
  },
  {
    category: "lexical",
    name: "digit-led names and number forms",
    dbml: "Table t {\n  2fa_code varchar\n  a float [default: 1e5]\n  b float [default: 0.000]\n  c int [default: 007]\n  d float [default: - 1.5]\n  e bigint [default: 12345678901234567890]\n  f int [default: +1]\n}\n",
  },
  {
    category: "lexical",
    name: "multi-line strings",
    dbml: `Project docs {
  Note: '''
    Line one
      indented
    Line three with 'quotes' and \\''' escaped
  '''
}

Table t {
  id int [note: '''single line in triple quotes''']
  body text [default: '''
  keeps its text
  ''']
}
`,
  },
  { category: "lexical", name: "no trailing newline", dbml: "Table t {\n  id int\n}" },
  { category: "lexical", name: "tabs for indentation", dbml: "Table t {\n\tid\tint\t[pk]\n\tname\ttext\n}\n" },

  // --- front matter ---
  {
    category: "front-matter",
    name: "front matter before a schema",
    dbml: `---
title: E-commerce database
owner: 'data-team'
updated: "2026-10-12"
---
Table orders {
  id int [pk]
  status varchar
}
`,
  },
  {
    category: "front-matter",
    name: "front matter with odd lines",
    dbml: `---

# not YAML: a line with no key is skipped
url: https://example.com:8080/docs
last-updated: 2026-12-22
title: 'Unclosed quote
diagram_type: erd
---- closes here, the rest of the line included
Table t {
  id int
}
`,
  },
  { category: "front-matter", name: "front matter only", dbml: "---\nk: v\n---\n" },
  { category: "front-matter", name: "empty front matter", dbml: "---\n---\nTable t {\n  id int\n}\n" },
  {
    category: "front-matter",
    name: "front matter with CRLF",
    dbml: crlf("---", "title: x", "---", "Table t {", "  id int", "}", ""),
  },

  // --- data lineage (Dep) ---
  {
    category: "dep",
    name: "dep short forms",
    dbml: `Table raw_orders {
  id int
  amount decimal
}
Table raw_events {
  id int
  payload json
}
Table stg_orders {
  id int
  revenue decimal
}
Table stg_events {
  id int
}

Dep: raw_orders -> stg_orders
Dep: stg_events <- raw_events [note: 'Daily load of raw events']
Dep order_revenue: raw_orders.amount -> stg_orders.revenue
Dep: raw_events.payload -> stg_events.id [owner: "data-team", lag_hours: 24]
DEP:
  raw_events.id
  -> stg_orders.id
`,
  },
  {
    category: "dep",
    name: "dep block",
    dbml: `Table raw_orders {
  id int
  amount decimal
}
Table raw_payments {
  id int
}
Table stg_orders {
  id int
  revenue decimal
}

Dep order_staging [color: #79AD51] {
  raw_orders -> stg_orders
  raw_payments -> stg_orders [lag_hours: 2]
  note: 'Join orders with payments, compute revenue'
  materialized: 'table'
  query: '''
    select o.id, sum(p.amount) as revenue
    from raw_orders o join raw_payments p on p.order_id = o.id
  '''
  owner: data_team
  refreshed: true
}

Dep { raw_payments.id -> stg_orders.id }
Dep empty {
}
`,
  },
  {
    category: "dep",
    name: "dep inline settings",
    dbml: `Table stg_orders {
  id int
  revenue decimal
}
Table report_revenue {
  total decimal
}

Table fct_orders [dep: <- stg_orders, note: 'facts'] {
  id int
  revenue decimal [dep: -> report_revenue.total, dep: <- stg_orders.revenue]
}
`,
  },
  {
    category: "dep",
    name: "dep across schemas",
    dbml: `Table raw.orders {
  id int
}
Table mart.orders {
  id int
}

Dep: raw.orders -> mart.orders
Dep: raw.orders.id -> mart.orders.id
`,
  },

  // --- diagram views ---
  {
    category: "diagram-view",
    name: "diagram views",
    dbml: `Table users {
  id int
}
Table sales.orders {
  id int
}
Table products {
  id int
}
Note reminder_note {
  'Check the order totals'
}
TableGroup group_2 {
  users
}

DiagramView full_view {
  Tables { * }
  Notes { * }
  TableGroups { * }
  Schemas { * }
}

DiagramView empty_view {}

DiagramView sales_view {
  Tables {
    users
    sales.orders
    products
  }
}

DiagramView mixed_view {
  Tables { * }
  Notes { reminder_note }
  TableGroups {
    group_2
  }
  Schemas { sales }
}
`,
  },
  {
    category: "diagram-view",
    name: "diagram view layout",
    dbml: `Table a {
  id int
}

diagramview "lower case" {
  tables {
  }
  notes { }
}
DIAGRAMVIEW
  upper_case
{ TABLES { a } }
`,
  },

  // --- metadata ---
  {
    category: "metadata",
    name: "metadata blocks",
    dbml: `Table users {
  id int [pk]
  email varchar
}
Table posts {
  id int
  user_id int
}
TableGroup g1 {
  users
}
Note reminder {
  'Check the owners'
}
Ref user_posts: posts.user_id > users.id
Dep posts_staging {
  users -> posts
}

Metadata Table users {
  owner: 'scott'
  note: 'scott is the owner'
}
Metadata Column users.id {
  pii: true
  masking: 'partial'
}
Metadata TableGroup g1 {
  team: 'growth'
  color: #3498DB
}
Metadata Note reminder {
  author: "docs"
}
Metadata Ref user_posts {
  owner: 'reporting'
  critical: true
}
Metadata Dep posts_staging {
  owner: 'analytics'
  lag_hours: 24
  ratio: -0.5
  hidden: none
}
`,
  },
  {
    category: "metadata",
    name: "metadata layout",
    dbml: `Table s.orders {
  id int
}

metadata table s.orders { owner: 'x' }
METADATA COLUMN
  s.orders.id
{
  pii
    : false
  tag:
    'id'
}
Metadata Table s.orders {}
`,
  },

  // --- keywords as names ---
  {
    category: "keywords",
    name: "keywords and settings in any case",
    dbml: `PROJECT p {
  NOTE: 'upper-case project note'
}
TABLE orders [HEADERCOLOR: #fff] {
  "order id" int [PK]
  Status varchar [NOT NULL, DEFAULT: 'new']
  INDEXES {
    "order id" [NAME: 'i', TYPE: hash, UNIQUE]
    ("order id", \`1\`)
  }
  CHECKS {
    \`"order id" > 0\`
  }
}
TABLE items {
  order_id int
}
REF: items.order_id > orders."order id" [DELETE: CASCADE, UPDATE: NO ACTION]
TABLEGROUP g {
  orders
}
ENUM e {
  a
}
TABLEPARTIAL p {
  x int
}
NOTE sticky {
  'shouting'
}
RECORDS items(order_id) {
  1
}
`,
  },
  {
    category: "keywords",
    name: "keywords as column names",
    dbml: `Table keyword_columns {
  note varchar
  ref int
  indexes int
  checks int
  records int
  table varchar
  enum varchar
  project varchar
  pk int
  null int
  default int
  as int
  Note: 'the real note'
}
`,
  },
  {
    category: "keywords",
    name: "keywords as table, enum and value names",
    dbml: `Table note {
  note note
}
Table indexes as checks {
  indexes int
}
enum ref {
  table
  enum
  note
}
Ref: note.note > indexes.indexes
`,
  },
  {
    category: "keywords",
    name: "keywords as element names",
    dbml: `Table records {
  id int [pk]
}
records records(id) {
  1
}
Table project as ref {
  pk int
}
Ref: ref.pk > records.id
TableGroup table {
  records
}
Note note {
  'a note called note'
}
TablePartial enum {
  x int
}
enum values {
  pk
  null
  default
  as
}
`,
  },
  {
    category: "keywords",
    name: "keywords as index columns",
    dbml: "Table t {\n  asc int\n  desc int\n  name int\n  type int\n  indexes {\n    (asc, desc)\n    name\n    type\n  }\n}\n",
  },

  // --- realistic schemas ---
  {
    category: "realistic",
    name: "full example with top-level comments",
    dbml: `// Use DBML to define your database structure
// Docs: https://dbml.dbdiagram.io/docs

Table follows {
  following_user_id integer
  followed_user_id integer
  created_at timestamp
}

Table users {
  id integer [primary key]
  username varchar
  role varchar
  created_at timestamp
}

Table posts {
  id integer [primary key]
  title varchar
  body text [note: 'Content of the post']
  user_id integer [not null]
  status varchar
  created_at timestamp
}

Ref user_posts: posts.user_id > users.id // many-to-one

Ref: users.id < follows.following_user_id

Ref: users.id < follows.followed_user_id
`,
  },
  {
    category: "realistic",
    name: "e-commerce schema",
    dbml: `Project ecommerce {
  database_type: 'PostgreSQL'
  Note: '''
    # E-commerce

    Customers, catalogue, carts, orders and shipping.
  '''
}

enum ecommerce.order_status {
  created [note: 'Waiting to be processed']
  paid
  shipped
  delivered
  cancelled
  refunded
}

enum ecommerce.product_status {
  out_of_stock
  in_stock
  running_low
}

Table ecommerce.merchants {
  id int [pk]
  country_code int
  merchant_name varchar
  "created at" varchar
  admin_id int [ref: > users.id]
  Note: 'Sellers on the marketplace'

  indexes {
    (id, country_code) [pk]
  }
}

Table users as U {
  id int [pk, increment]
  full_name varchar [not null]
  email varchar(320) [unique, not null]
  gender varchar(1)
  date_of_birth date
  created_at timestamp [default: \`now()\`]
  country_code int [ref: > countries.code]

  indexes {
    \`lower(email)\` [unique, name: 'users_email_ci']
    created_at
  }
}

Table countries {
  code int [pk]
  name varchar
  continent_name varchar
}

Table ecommerce.product_tags {
  id int [pk]
  name varchar
}

Table ecommerce.products [headercolor: #24BAB1] {
  id int [pk]
  name varchar [not null]
  merchant_id int [not null]
  price decimal(10, 2) [default: 0, check: \`price >= 0\`]
  status ecommerce.product_status
  tags int[]
  created_at datetime [default: \`now()\`]

  indexes {
    (merchant_id, status) [name: 'product_status']
    id [unique]
  }
}

Table ecommerce.product_tag_links {
  product_id int [ref: > ecommerce.products.id]
  tag_id int [ref: > ecommerce.product_tags.id]

  indexes {
    (product_id, tag_id) [pk]
  }
}

Table ecommerce.carts {
  id int [pk]
  user_id int [ref: - U.id]
  updated_at timestamp
}

Table ecommerce.cart_items {
  cart_id int
  product_id int
  quantity int [default: 1, check: \`quantity > 0\`]

  indexes {
    (cart_id, product_id) [pk]
  }
}

Table ecommerce.orders {
  id int [pk]
  user_id int [not null, unique]
  status ecommerce.order_status [default: ecommerce.order_status.created]
  total decimal(12, 2)
  created_at varchar [note: 'When order created']

  checks {
    \`total >= 0\` [name: 'orders_total_positive']
  }
}

Table ecommerce.order_items {
  order_id int
  product_id int
  quantity int [default: 1]
  unit_price decimal(10, 2)

  indexes {
    (order_id, product_id) [unique]
  }
}

Table ecommerce.shipments {
  id int [pk]
  order_id int [ref: - ecommerce.orders.id]
  carrier varchar
  tracking_code varchar [unique, null]
  shipped_at timestamp
}

Ref: ecommerce.orders.user_id > U.id [delete: restrict]
Ref: ecommerce.order_items.order_id > ecommerce.orders.id [delete: cascade]
Ref: ecommerce.order_items.product_id > ecommerce.products.id
Ref: ecommerce.products.merchant_id > ecommerce.merchants.id
Ref: ecommerce.cart_items.(cart_id) > ecommerce.carts.(id) [delete: cascade]
Ref: ecommerce.cart_items.product_id > ecommerce.products.id

TableGroup storefront [color: #24BAB1] {
  ecommerce.products
  ecommerce.product_tags
  ecommerce.product_tag_links
  ecommerce.merchants
}

TableGroup checkout {
  ecommerce.carts
  ecommerce.cart_items
  ecommerce.orders
  ecommerce.order_items
  ecommerce.shipments
  Note: 'From cart to doorstep'
}

records countries(code, name, continent_name) {
  47, 'Norway', 'Europe'
  81, 'Japan', 'Asia'
  1, 'United States', 'North America'
}
`,
  },
  {
    category: "realistic",
    name: "blog schema",
    dbml: `Project blog {
  database_type: 'MySQL'
  Note: 'A small multi-author blog'
}

enum post_state {
  draft
  scheduled
  published [note: 'visible to readers']
  archived
}

TablePartial timestamps {
  created_at datetime [not null, default: \`CURRENT_TIMESTAMP\`]
  updated_at datetime [null]
}

Table authors {
  id int [pk, increment]
  handle varchar(40) [unique, not null]
  display_name varchar(120)
  bio text
  avatar_url varchar
  ~timestamps
}

Table posts {
  id int [pk, increment]
  author_id int [not null, ref: > authors.id]
  slug varchar(200) [not null]
  title varchar(200) [not null]
  body longtext
  state post_state [default: 'draft']
  published_at datetime
  ~timestamps

  indexes {
    slug [unique]
    (author_id, published_at) [name: 'author_timeline']
  }
  Note {
    'One row per article. The slug is unique site-wide.'
  }
}

Table tags {
  id int [pk, increment]
  name varchar(50) [unique]
}

Table post_tags {
  post_id int [ref: > posts.id]
  tag_id int [ref: > tags.id]

  indexes {
    (post_id, tag_id) [pk]
  }
}

Table comments {
  id int [pk, increment]
  post_id int [not null]
  parent_id int [null, note: 'threaded replies']
  author_name varchar(80)
  body text [not null]
  approved boolean [default: false]
  ~timestamps

  checks {
    \`char_length(body) > 0\`
  }
}

Ref: comments.post_id > posts.id [delete: cascade]
Ref: comments.parent_id > comments.id [delete: set null]

Note editorial_flow [color: #8E44AD] {
  '''
  Drafts are private. Scheduled posts publish
  automatically at published_at.
  '''
}

records tags(id, name) {
  1, 'engineering'
  2, 'culture'
  3, 'release notes'
}
`,
  },
  {
    category: "realistic",
    name: "saas multi-tenant schema",
    dbml: `Project saas {
  database_type: 'PostgreSQL'
  Note: 'Row-level multi-tenancy: every tenant-owned row carries tenant_id'
}

enum core.plan_tier {
  free
  team
  business
  enterprise
}

enum core.member_role {
  owner
  admin
  member
  "read-only"
}

TablePartial tenant_owned {
  tenant_id uuid [not null, ref: > core.tenants.id]
  indexes {
    tenant_id
  }
}

TablePartial audited {
  created_at timestamptz [not null, default: \`now()\`]
  created_by uuid [ref: > core.users.id]
  updated_at timestamptz
}

Table core.tenants [headercolor: #1E8449] {
  id uuid [pk, default: \`gen_random_uuid()\`]
  slug citext [unique, not null]
  name text [not null]
  plan core.plan_tier [not null, default: core.plan_tier.free]
  seats int [default: 5, check: \`seats > 0\`]
  settings jsonb [default: '{}']
  ~audited
}

Table core.users {
  id uuid [pk, default: \`gen_random_uuid()\`]
  email citext [unique, not null]
  name text
  last_seen_at timestamptz
}

Table core.memberships {
  ~tenant_owned
  user_id uuid [not null]
  role core.member_role [not null, default: 'member']
  ~audited

  indexes {
    (tenant_id, user_id) [unique, name: 'memberships_tenant_user']
  }
}

Table app.projects {
  id uuid [pk]
  ~tenant_owned
  name text [not null]
  archived boolean [default: false]
  ~audited

  indexes {
    (tenant_id, name) [unique]
    (tenant_id, \`lower(name)\`) [type: btree]
  }
}

Table app.tasks {
  id bigint [pk, increment]
  ~tenant_owned
  project_id uuid [not null]
  assignee_id uuid [null]
  title text [not null]
  priority smallint [default: 3]
  due_on date
  ~audited

  checks {
    \`priority between 1 and 5\` [name: 'tasks_priority_range']
  }
}

Table billing.subscriptions {
  id uuid [pk]
  tenant_id uuid [unique, not null]
  stripe_customer_id text [unique]
  current_period_end timestamptz
  cancel_at_period_end boolean [default: false]
}

Table billing.invoices {
  id uuid [pk]
  subscription_id uuid [not null]
  amount_cents bigint [not null]
  currency char(3) [default: 'USD']
  issued_at timestamptz
  paid_at timestamptz [null]
}

Ref: core.memberships.user_id > core.users.id [delete: cascade]
Ref: app.tasks.project_id > app.projects.id [delete: cascade]
Ref: app.tasks.assignee_id > core.users.id [delete: set null]
Ref: billing.subscriptions.tenant_id - core.tenants.id
Ref: billing.invoices.subscription_id > billing.subscriptions.id
Ref tenant_scoped_tasks: app.tasks.(tenant_id, project_id) > app.projects.(tenant_id, id)

TableGroup identity [color: #1E8449] {
  core.tenants
  core.users
  core.memberships
}

TableGroup work {
  app.projects
  app.tasks
}

TableGroup billing [note: 'Owned by the payments team'] {
  billing.subscriptions
  billing.invoices
}

records core.tenants(id, slug, name, plan, seats) [example] {
  '00000000-0000-0000-0000-000000000001', 'acme', 'Acme Inc.', core.plan_tier.business, 50
  '00000000-0000-0000-0000-000000000002', 'globex', 'Globex', core.plan_tier.free,
}
`,
  },
  {
    category: "realistic",
    name: "hr and payroll schema",
    dbml: `Project hr {
  database_type: 'SQL Server'
}

Enum hr.employment_type {
  full_time
  part_time
  contractor
  intern
}

Table hr.departments {
  id int [pk, increment]
  name nvarchar(100) [not null, unique]
  parent_id int [ref: > hr.departments.id]
  cost_center varchar(12)
}

Table hr.employees as E {
  id int [pk, increment]
  employee_no varchar(10) [unique, not null]
  first_name nvarchar(60) [not null]
  last_name nvarchar(60) [not null]
  department_id int [not null]
  manager_id int [ref: > E.id]
  type hr.employment_type [default: hr.employment_type.full_time]
  hired_on date [not null]
  terminated_on date [null]

  checks {
    \`terminated_on is null or terminated_on >= hired_on\`
  }
}

Table payroll.salaries {
  employee_id int
  effective_from date
  amount decimal(12, 2) [not null, check: \`amount > 0\`]
  currency char(3) [default: 'EUR']

  indexes {
    (employee_id, effective_from) [pk]
  }
}

Table payroll.payslips {
  id bigint [pk, increment]
  employee_id int [not null]
  period char(7) [note: 'YYYY-MM']
  gross decimal(12, 2)
  net decimal(12, 2)

  indexes {
    (employee_id, period) [unique, name: 'payslip_per_period']
  }
}

Ref: payroll.salaries.employee_id > E.id [delete: cascade]
Ref: payroll.payslips.employee_id > E.id

Ref {
  hr.departments.id < hr.employees.department_id [update: cascade]
}

TableGroup people [color: #c0392b] {
  hr.departments
  hr.employees
}

TableGroup money {
  payroll.salaries
  payroll.payslips
}
`,
  },
  {
    category: "realistic",
    name: "iot telemetry schema",
    dbml: `/*
 * Device telemetry: fleets of devices push readings
 * that roll up into hourly aggregates.
 */
Table fleets {
  id serial [pk]
  name text [not null]
}

Table devices {
  id uuid [pk]
  fleet_id int [ref: > fleets.id, not null]
  serial_no text [unique]
  firmware text
  location point
  tags text[]
  last_heartbeat timestamptz
}

Table readings {
  device_id uuid
  taken_at timestamptz
  metric text
  value "double precision"
  quality smallint [default: 100]

  indexes {
    (device_id, taken_at, metric) [pk]
    (metric, taken_at [desc]) [name: 'readings_by_metric']
  }
}

Table hourly_rollups {
  device_id uuid
  hour timestamptz
  metric text
  min "double precision"
  max "double precision"
  avg "double precision"
  samples int

  indexes {
    (device_id, hour, metric) [unique]
  }
}

Ref: readings.device_id > devices.id [delete: cascade]
Ref: hourly_rollups.(device_id) > devices.(id)

Note retention [color: #e67e22] {
  'Raw readings are kept 30 days; rollups for 2 years.'
}
`,
  },
  // --- database.io ---
  // database.io's corpus (its old parser's golden inputs, relayed 2026-12-25),
  // the entries this corpus didn't already have; parser-kit's goldens pin them
  // for database.io now. The bench leaves them out (see bench/dbml.bench.ts).
  {
    category: "database.io",
    name: "database.io: table basic",
    dbml: "Table users {\n                    name string\n                    age int\n                }",
  },
  {
    category: "database.io",
    name: "database.io: table with schema name",
    dbml: "Table ecommerce.users {\n                    name string\n                    age int\n                }",
  },
  {
    category: "database.io",
    name: "database.io: table alias",
    dbml: "Table ecommerce.users as p {\n                    name string\n                    age int\n                }",
  },
  {
    category: "database.io",
    name: "database.io: table quoted name",
    dbml: 'Table "users" {\n                    name string\n                    age int\n                }',
  },
  {
    category: "database.io",
    name: "database.io: table quoted schema and alias",
    dbml: 'Table "ecom"."users" as "A" {\n                    name string\n                    age int\n                }',
  },
  {
    category: "database.io",
    name: "database.io: table quoted schema name",
    dbml: 'Table "ecom"."users" {\n                    name string\n                    age int\n                }',
  },
  {
    category: "database.io",
    name: "database.io: table quoted row name and type",
    dbml: 'Table "ecom"."users" {\n                    "name" "string"\n                    age "int"\n                }',
  },
  {
    category: "database.io",
    name: "database.io: props pk and not null",
    dbml: "Table users {\n                        name string [pk, not null]\n                        age int\n                    }",
  },
  {
    category: "database.io",
    name: "database.io: props empty list",
    dbml: "Table users {\n                        name string []\n                    }",
  },
  {
    category: "database.io",
    name: "database.io: default string",
    dbml: "Table users {\n                    name string [default: 'Hello']\n                }",
  },
  {
    category: "database.io",
    name: "database.io: default number",
    dbml: "Table users {\n                    name string [default: 100]\n                }",
  },
  {
    category: "database.io",
    name: "database.io: default float",
    dbml: "Table users {\n                    name string [default: 1.5]\n                }",
  },
  {
    category: "database.io",
    name: "database.io: default negative number",
    dbml: "Table users {\n                    name string [default: -3]\n                }",
  },
  {
    category: "database.io",
    name: "database.io: default negative float",
    dbml: "Table users {\n                    name string [default: -2.75]\n                }",
  },
  {
    category: "database.io",
    name: "database.io: default true",
    dbml: "Table users {\n                    name string [default: true]\n                }",
  },
  {
    category: "database.io",
    name: "database.io: default false",
    dbml: "Table users {\n                    name string [default: false]\n                }",
  },
  {
    category: "database.io",
    name: "database.io: default null",
    dbml: "Table users {\n                    name string [default: null]\n                }",
  },
  {
    category: "database.io",
    name: "database.io: note prop",
    dbml: "Table users {\n                name string [note: 'Note']\n            }",
  },
  {
    category: "database.io",
    name: "database.io: check prop expression",
    dbml: "Table users {\n  age int [check: `age > 0`]\n}",
  },
  {
    category: "database.io",
    name: "database.io: type length",
    dbml: "Table users {\n                    name varchar(256)\n                    age int\n                }",
  },
  {
    category: "database.io",
    name: "database.io: type length multiple",
    dbml: "Table users {\n                    name varchar(10, 256)\n                    age int\n                }",
  },
  {
    category: "database.io",
    name: "database.io: table note quote string",
    dbml: 'Table users {\n                    name varchar(256)\n                    age int\n                    Note: "Hello World"\n                }',
  },
  {
    category: "database.io",
    name: "database.io: table note string",
    dbml: "Table users {\n                    name varchar(256)\n                    age int\n                    Note: 'Hi'\n                }",
  },
  {
    category: "database.io",
    name: "database.io: table note multiline string",
    dbml: "Table users {\n                    name varchar(256)\n                    age int\n                    Note: '''\n      line one\n      line two\n      '''\n                }",
  },
  {
    category: "database.io",
    name: "database.io: table settings headercolor short hex",
    dbml: "Table users [headercolor: #FF3] {\n                    name varchar(256)\n                    age int\n                }",
  },
  {
    category: "database.io",
    name: "database.io: table settings headercolor long hex",
    dbml: "Table users [headercolor: #000fff] {\n                    name varchar(256)\n                    age int\n                }",
  },
  {
    category: "database.io",
    name: "database.io: table settings invalid note setting",
    dbml: "Table users [note: 'Hello'] {\n                        name varchar(256)\n                        age int\n                    }",
  },
  {
    category: "database.io",
    name: "database.io: enum basic",
    dbml: "Enum users {\n                BLOCKED\n                DELETED\n            }",
  },
  {
    category: "database.io",
    name: "database.io: enum alias",
    dbml: "Enum users as t {\n                BLOCKED\n                DELETED\n            }",
  },
  {
    category: "database.io",
    name: "database.io: enum quoted names",
    dbml: 'Enum "ecom"."users" as "t" {\n                BLOCKED\n                DELETED\n            }',
  },
  {
    category: "database.io",
    name: "database.io: enum props",
    dbml: 'Enum "ecom"."users" as "t" {\n                BLOCKED [note: "Hello World"]\n                DELETED\n            }',
  },
  {
    category: "database.io",
    name: "database.io: sticky note single line",
    dbml: "Note single_line_note {\n'This is a single line note'\n}",
  },
  {
    category: "database.io",
    name: "database.io: sticky note quoted",
    dbml: 'Note "quoted_note" {\n"This is a single line note"\n}',
  },
  {
    category: "database.io",
    name: "database.io: project with database_type and note",
    dbml: "Project my_project {\n  database_type: 'PostgreSQL'\n  Note: 'a description'\n}",
  },
  {
    category: "database.io",
    name: "database.io: project without a name",
    dbml: "Project {\n  database_type: 'MySQL'\n}",
  },
  {
    category: "database.io",
    name: "database.io: table partial definition",
    dbml: "TablePartial base {\n  id int [pk]\n}",
  },
  { category: "database.io", name: "database.io: table without injections", dbml: "Table users {\n  name varchar\n}" },
  { category: "database.io", name: "database.io: case insensitive table", dbml: "table users {\n  id int [pk]\n}" },
  {
    category: "database.io",
    name: "database.io: case insensitive uppercase table",
    dbml: "TABLE users {\n  id INT [PK]\n}",
  },
  { category: "database.io", name: "database.io: case insensitive enum", dbml: "Enum e {\n  A\n}" },
  {
    category: "database.io",
    name: "database.io: case insensitive project",
    dbml: "project p {\n  database_type: 'PG'\n}",
  },
  {
    category: "database.io",
    name: "database.io: full example with top level comments",
    dbml: "// Use DBML to define your database structure\n            // Docs: https://dbml.dbdiagram.io/docs\n\n            Table follows {\n              following_user_id integer\n              followed_user_id integer\n              created_at timestamp\n            }\n\n            Table users {\n              id integer [primary key]\n              username varchar\n              role varchar\n              created_at timestamp\n            }\n\n            Table posts {\n              id integer [primary key]\n              title varchar\n              body text [note: 'Content of the post']\n              user_id integer\n              status varchar\n              created_at timestamp\n            }\n\n            Ref: posts.user_id > users.id // many-to-one\n\n            Ref: users.id < follows.following_user_id\n\n            Ref: users.id < follows.followed_user_id",
  },
  {
    category: "database.io",
    name: "database.io: blank lines between table rows",
    dbml: "Table users {\n\n                    name string\n\n                    age int\n\n                }",
  },
  {
    category: "database.io",
    name: "database.io: blank lines between enum rows",
    dbml: "Enum status {\n                    draft\n\n                    published\n                }",
  },
  {
    category: "database.io",
    name: "database.io: comment lines and trailing comments in table body",
    dbml: "Table users { // trailing comment\n                    // comment line\n                    name string // trailing comment\n                    /* multiline\n                       comment */\n                    age int\n                    // comment before closing brace\n                }",
  },
  {
    category: "database.io",
    name: "database.io: blank lines and comments round-trip source",
    dbml: "Table users {\n                    id int [pk]\n\n                    // the user's handle\n                    name string\n                }",
  },
  {
    category: "database.io",
    name: "database.io: diagnostics valid script",
    dbml: "Table users {\n      id int\n    }",
  },
];

/**
 * Invalid DBML, one entry per meaningful error path: `dbml.parse` must reject
 * every entry, and `parity.test.ts` pins what `dbml.diagnose` reports for it.
 * Some are trailed by a valid element, so a future recovery change shows up
 * as that element appearing in the recovered AST.
 */
export const MALFORMED: Sample[] = [
  // --- program ---
  { category: "program", name: "invalid top-level word", dbml: "Tabel users {\n  id int\n}\n" },
  // A punctuation token where an element keyword is due, rather than a word.
  { category: "program", name: "stray closing brace", dbml: "}\nTable t {\n  id int\n}\n" },
  {
    category: "program",
    name: "garbage between elements",
    dbml: "Table a {\n  id int\n}\n42\nTable b {\n  id int\n}\n",
  },

  // --- table headers ---
  { category: "table-names", name: "table without a name", dbml: "Table {\n  id int\n}\n" },
  { category: "table-names", name: "table missing open brace", dbml: "Table users\n  id int\n}\n" },
  // Accepted by @dbml/core's parser; rejected here on purpose (a known difference).
  { category: "table-names", name: "table name with three parts", dbml: "Table a.b.c {\n  id int\n}\n" },
  { category: "table-names", name: "alias without a name", dbml: "Table users as {\n  id int\n}\n" },
  { category: "table-names", name: "unclosed table body", dbml: "Table users {\n  id int\n" },

  // --- columns ---
  { category: "columns", name: "column without a type", dbml: "Table t {\n  id\n}\nTable ok {\n  id int\n}\n" },
  {
    category: "columns",
    name: "comma between columns",
    dbml: "Table t {\n  id int,\n  name text\n}\n",
  },
  {
    category: "columns",
    name: "bad column mid-table",
    dbml: "Table t {\n  id int\n  42 bad\n  name text\n}\nTable ok {\n  id int\n}\n",
  },
  { category: "column-settings", name: "invalid column setting", dbml: "Table t {\n  id int [primary]\n}\n" },
  {
    category: "column-settings",
    name: "column settings end of file",
    dbml: "Table t {\n  id int [pk, not null",
  },
  {
    category: "column-settings",
    name: "missing comma between settings",
    dbml: "Table t {\n  id int [default: 1 2]\n}\n",
  },
  { category: "column-settings", name: "trailing comma in settings", dbml: "Table t {\n  id int [pk,]\n}\n" },

  // --- defaults ---
  {
    category: "defaults",
    name: "default invalid type",
    dbml: "Table t {\n  c int [default: [1]]\n}\n",
  },
  { category: "defaults", name: "default end of file", dbml: "Table t {\n  c int [default:" },

  // --- ref, note and check settings ---
  {
    category: "column-settings",
    name: "ref setting without a relation",
    dbml: "Table t {\n  c int [ref: u.id]\n}\n",
  },
  {
    category: "column-settings",
    name: "ref setting invalid type",
    dbml: "Table t {\n  c int [ref: > 'users.id']\n}\n",
  },
  // Accepted by @dbml/core when the column exists (a one-part target means the current table);
  // rejected here on purpose (a known difference).
  { category: "column-settings", name: "ref setting single-part target", dbml: "Table t {\n  c int [ref: > id]\n}\n" },
  { category: "column-settings", name: "note setting invalid type", dbml: "Table t {\n  c int [note: 42]\n}\n" },
  { category: "column-settings", name: "note setting invalid syntax", dbml: "Table t {\n  c int [note 'x']\n}\n" },
  {
    category: "column-settings",
    name: "check setting not an expression",
    dbml: "Table t {\n  c int [check: 'c > 0']\n}\n",
  },

  // --- types ---
  { category: "types", name: "unclosed type args", dbml: "Table t {\n  c varchar(255\n}\n" },

  // --- table settings and notes ---
  {
    category: "table-settings",
    name: "headercolor string value",
    dbml: "Table t [headercolor: 'red'] {\n  id int\n}\n",
  },
  { category: "table-settings", name: "table note setting invalid type", dbml: "Table t [note: 42] {\n  id int\n}\n" },
  // A header's settings list must start on the header's line, as in @dbml/core.
  {
    category: "table-settings",
    name: "table settings on a later line",
    dbml: "Table t\n  [headercolor: #000, note: 'x'] {\n  id int\n}\n",
  },
  { category: "table-settings", name: "table setting not null", dbml: "Table t [not null] {\n  id int\n}\n" },
  { category: "notes", name: "table note without a value", dbml: "Table t {\n  id int\n  Note:\n}\n" },
  {
    category: "notes",
    name: "unterminated string",
    dbml: "Table t {\n  id int [note: 'oops]\n}\nTable ok {\n  id int\n}\n",
  },
  {
    category: "notes",
    name: "unterminated multiline string",
    dbml: "Table t {\n  id int\n  Note: '''never closed\n}\n",
  },

  // --- refs ---
  // The right endpoint may sit on the next line, so the input ends right after the relation.
  { category: "refs", name: "ref missing endpoint", dbml: "Ref: users.id >\n" },
  { category: "refs", name: "ref missing relation", dbml: "Ref: users.id posts.user_id\n" },
  { category: "refs", name: "ref endpoint without a column", dbml: "Ref: users > posts.user_id\n" },
  {
    category: "refs",
    name: "ref invalid action",
    dbml: "Ref: a.x > b.y [delete: explode]\n",
  },
  { category: "refs", name: "ref long form with two relationships", dbml: "Ref {\n  a.x > b.y\n  c.x > d.y\n}\n" },
  // Accepted by @dbml/core when the three-part table exists; rejected here on purpose (a known
  // difference that follows from "table name with three parts").
  { category: "refs", name: "ref endpoint with four parts", dbml: "Ref: a.b.c.d > e.f\n" },

  // --- enums ---
  { category: "enums", name: "enum invalid comma", dbml: "enum status {\n  active,\n  inactive\n}\n" },
  { category: "enums", name: "enum invalid pk prop", dbml: "enum status {\n  active [pk]\n}\n" },

  // --- indexes and checks ---
  {
    category: "indexes",
    name: "index unknown setting",
    dbml: "Table t {\n  a int\n  indexes {\n    a [clustered]\n  }\n}\n",
  },
  {
    category: "indexes",
    name: "index unclosed composite",
    dbml: "Table t {\n  a int\n  indexes {\n    (a, b\n  }\n}\n",
  },
  {
    category: "checks",
    name: "check entry not an expression",
    dbml: "Table t {\n  a int\n  checks {\n    a > 0\n  }\n}\n",
  },

  // --- groups, sticky notes, partials ---
  { category: "groups", name: "table group without a name", dbml: "TableGroup {\n  a\n}\n" },
  { category: "groups", name: "named note inside a table group", dbml: "TableGroup g {\n  a\n  Note n { 'x' }\n}\n" },
  { category: "sticky-notes", name: "sticky note without text", dbml: "Note n {\n}\n" },
  { category: "partials", name: "injection without a name", dbml: "Table t {\n  ~\n}\n" },
  { category: "partials", name: "records inside a table partial", dbml: "TablePartial p {\n  records { 1 }\n}\n" },

  // A partial's header takes no custom settings, unlike a table's.
  { category: "partials", name: "table partial custom setting", dbml: "TablePartial p [owner: 'x'] {\n  a int\n}\n" },
  { category: "sticky-notes", name: "sticky note color string", dbml: "Note n [color: 'red'] {\n  'x'\n}\n" },

  // --- records ---
  { category: "records", name: "records unclosed column list", dbml: "records t(a, b {\n  1, 2\n}\n" },
  { category: "records", name: "records invalid value", dbml: "records t(a) {\n  [1]\n}\n" },

  // --- project ---
  { category: "project", name: "project property with a number", dbml: "Project p {\n  version: 2\n}\n" },
  { category: "project", name: "project with settings", dbml: "Project p [note: 'x'] {\n  a: 'b'\n}\n" },

  // --- lexical ---
  { category: "lexical", name: "unknown character", dbml: "Table t {\n  id int $\n}\n" },
  { category: "lexical", name: "unterminated block comment", dbml: "Table t {\n  id int\n}\n/* never closed\n" },
  { category: "lexical", name: "unterminated quoted name", dbml: 'Table "users {\n  id int\n}\n' },
  { category: "lexical", name: "unterminated expression", dbml: "Table t {\n  id int [default: `now()]\n}\n" },
  // The lexer path of "unknown character", kept because it is the commonest SQL habit.
  { category: "lexical", name: "trailing semicolon", dbml: "Table t {\n  id int\n};\n" },

  // --- front matter ---
  { category: "front-matter", name: "front matter not closed", dbml: "---\ntitle: x\nTable t {\n  id int\n}\n" },
  {
    category: "front-matter",
    name: "front matter after a blank line",
    dbml: "\n---\ntitle: x\n---\nTable t {\n  id int\n}\n",
  },
  {
    category: "front-matter",
    name: "front matter opening with a trailing space",
    dbml: "--- \ntitle: x\n---\nTable t {\n  id int\n}\n",
  },
  {
    category: "front-matter",
    name: "second front matter",
    dbml: "---\ntitle: x\n---\n---\nowner: y\n---\nTable t {\n  id int\n}\n",
  },

  // An architecture file: core reads it as its architecture language, this
  // package rejects it (a known difference). The benches leave the
  // `architecture` category out: `@dbml/parse` reads it as a different file kind.
  {
    category: "architecture",
    name: "architecture file",
    dbml: "---\ndiagram_type: arch\n---\nServer api\nDatabase db\nLink: api > db\n",
  },

  // --- data lineage (Dep) ---
  {
    category: "dep",
    name: "dep with a spaced arrow",
    dbml: "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep: a - > b\n",
  },
  {
    category: "dep",
    name: "dep with a ref relation",
    dbml: "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep: a > b\n",
  },
  {
    category: "dep",
    name: "dep with two edges on a line",
    dbml: "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d {\n  a -> b a -> b\n}\n",
  },
  {
    category: "dep",
    name: "dep with an alias",
    dbml: "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d as D: a -> b\n",
  },
  {
    category: "dep",
    name: "dep inline without an arrow",
    dbml: "Table a {\n  id int\n}\nTable b [dep: a] {\n  id int\n}\n",
  },
  {
    category: "dep",
    name: "dep body value an expression",
    dbml: "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d {\n  a -> b\n  q: `select 1`\n}\n",
  },
  // Accepted by @dbml/core's parser; rejected here on purpose (a known difference).
  {
    category: "dep",
    name: "dep endpoint with four parts",
    dbml: "Table s.t {\n  id int\n}\nTable b {\n  id int\n}\nDep: x.s.t.id -> b\n",
  },
  {
    category: "dep",
    name: "dep composite endpoint",
    dbml: "Table a {\n  id int\n  x int\n}\nTable b {\n  id int\n  y int\n}\nDep: a.(id, x) -> b.(id, y)\n",
  },
  {
    category: "dep",
    name: "dep named note in a body",
    dbml: "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d {\n  a -> b\n  Note n { 'x' }\n}\n",
  },

  // --- diagram views ---
  { category: "diagram-view", name: "diagram view without a name", dbml: "DiagramView {\n  Tables { * }\n}\n" },
  { category: "diagram-view", name: "diagram view unknown block", dbml: "DiagramView v {\n  Columns { * }\n}\n" },
  {
    category: "diagram-view",
    name: "diagram view two names on a line",
    dbml: "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDiagramView v {\n  Tables { a b }\n}\n",
  },
  { category: "diagram-view", name: "diagram view with settings", dbml: "DiagramView v [note: 'x'] {\n}\n" },
  // Accepted by @dbml/core's parser; rejected here on purpose (a known difference).
  {
    category: "diagram-view",
    name: "diagram view comma-separated names",
    dbml: "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDiagramView v {\n  Tables { a, b }\n}\n",
  },

  // --- metadata ---
  {
    category: "metadata",
    name: "metadata unknown target kind",
    dbml: "Table a {\n  id int\n}\nMetadata Enum a {\n  k: 1\n}\n",
  },
  { category: "metadata", name: "metadata without a name", dbml: "Metadata Table {\n  k: 1\n}\n" },
  {
    category: "metadata",
    name: "metadata bare word value",
    dbml: "Table a {\n  id int\n}\nMetadata Table a {\n  owner: scott\n}\n",
  },
  {
    category: "metadata",
    name: "metadata two fields on a line",
    dbml: "Table a {\n  id int\n}\nMetadata Table a {\n  k: 1 j: 2\n}\n",
  },
  {
    category: "metadata",
    name: "metadata known key of the wrong type",
    dbml: "Table a {\n  id int\n}\nMetadata Table a {\n  note: true\n  headercolor: 'red'\n}\n",
  },
  {
    category: "metadata",
    name: "metadata note color of the wrong type",
    dbml: "Note n {\n  'x'\n}\nMetadata Note n {\n  color: 'red'\n}\n",
  },
  // Accepted by @dbml/core's parser; rejected here on purpose (a known difference).
  {
    category: "metadata",
    name: "metadata with an alias",
    dbml: "Table a {\n  id int\n}\nMetadata Table a as A {\n  k: 1\n}\n",
  },

  // --- use and reuse ---
  { category: "use", name: "use without from", dbml: "use * './base'\n" },
  { category: "use", name: "use with a double-quoted path", dbml: 'use * from "./base"\n' },
  { category: "use", name: "use with an unknown kind", dbml: "use {\n  view v\n} from './base'\n" },
  { category: "use", name: "use with two specifiers on a line", dbml: "use { table a enum b } from './base'\n" },

  // --- settings named after Object.prototype members ---
  // `@dbml/core` 13.1.1 crashes on these (see `CORE_CRASHES`).
  {
    category: "column-settings",
    name: "column setting named constructor",
    dbml: "Table t {\n  id int [constructor]\n}\n",
  },

  // --- recovery: several errors in one document ---
  // Each holds errors after its first, and valid parts around them, so the
  // diagnostics golden pins what `diagnose` resynchronises at and what it keeps.
  {
    category: "recovery",
    name: "errors in several tables",
    dbml: "Table a {\n  id int\n  42 bad\n}\nTable b [note: 1] {\n  id int\n}\nTable c {\n  id\n  name text\n}\n",
  },
  {
    category: "recovery",
    name: "bad lines throughout a table",
    dbml: "Table t {\n  id int\n  , oops\n  name text\n  email\n  age int [pk unique]\n  created_at timestamp\n}\n",
  },
  {
    category: "recovery",
    name: "errors in several settings",
    dbml: "Table t {\n  id int [default: , note: 42, pk, ref: u.id, unique]\n  name text\n}\n",
  },
  {
    category: "recovery",
    name: "header error then valid elements",
    dbml: "Table {\n  id int\n}\nRef: a.id > b.id\nEnum e {\n  v\n}\nTable t as {\n  x int\n}\nTable ok {\n  x int\n}\n",
  },
  {
    category: "recovery",
    name: "errors in nested blocks",
    dbml: "Table t {\n  a int\n  indexes {\n    a [clustered]\n    (a, b) [unique]\n    [pk\n  }\n  checks {\n    a > 0\n    `a > 0` [name: 1]\n  }\n  b int\n}\n",
  },
  {
    category: "recovery",
    name: "missing open brace then a valid table",
    dbml: "Table users\n  id int\n  note text\n  Note: 'x'\n  table varchar\n}\nTable ok {\n  id int\n}\n",
  },
  {
    category: "recovery",
    name: "garbage lines between elements",
    dbml: "42\nTable a {\n  id int\n}\n}\nfoo bar\nEnum e {\n  v\n}\n] [\n",
  },
  {
    category: "recovery",
    name: "errors in refs",
    dbml: "Ref: a.x b.y\nRef {\n  a.x >\n}\nRef {\n  a.x > b.y\n  c.x > d.y\n}\nRef: c.x > d.y [delete: explode, color: #fff]\n",
  },
  {
    category: "recovery",
    name: "errors in enum values",
    dbml: "enum e {\n  a,\n  b [pk]\n  c\n  d [note: 1, note: 'ok']\n}\n",
  },
  {
    category: "recovery",
    name: "errors in records rows",
    dbml: "records t(a, b) {\n  1, [2]\n  3, 4\n  5 6\n  'x', true\n}\n",
  },
  {
    category: "recovery",
    name: "errors in a project, a group and a sticky note",
    dbml: "Project p {\n  version: 2\n  name: 'x'\n}\nTableGroup g {\n  a b\n  c\n}\nNote n {\n}\nNote m {\n  'ok'\n}\n",
  },
  {
    category: "recovery",
    name: "unclosed body after an earlier error",
    dbml: "Table a {\n  42\n  id int\n",
  },
  {
    category: "recovery",
    name: "unclosed nested block at end of input",
    dbml: "Table a {\n  id int\n  indexes {\n    (id\n",
  },
  {
    category: "recovery",
    name: "errors in single-line bodies",
    dbml: "Table a { id int, }\nTable b { x }\nTable c { y int }\n",
  },
  {
    category: "recovery",
    name: "junk after complete items",
    dbml: "Table a {\n  id int pk junk\n  name text [note: 'n'] more\n}\nRef: a.id > b.id junk\nTable b {\n  id int\n}\n",
  },
  {
    category: "recovery",
    name: "unterminated string then valid elements",
    dbml: "Table a {\n  id int [note: 'oops]\n  name text\n}\nTable b {\n  Note: 'never closed\n  id int\n}\nEnum e {\n  v\n}\n",
  },
  {
    category: "recovery",
    name: "bad block notes in a table",
    dbml: "Table a {\n  Note { }\n  id int\n  Note { 'x' 'y' }\n  name text\n}\nTable b {\n  id int\n}\n",
  },
  {
    category: "recovery",
    name: "lexer errors in several places",
    dbml: "Table a {\n  id int $\n  name text\n}\n@\nTable b {\n  id int [default: `now()]\n  x int\n}\n",
  },
  // --- database.io ---
  // database.io's malformed inputs (see the database.io entries in CORPUS).
  { category: "database.io", name: "database.io: invalid top-level word", dbml: "someone" },
  {
    category: "database.io",
    name: "database.io: props invalid prop",
    dbml: 'Table users {\n                        name string ["props"]\n                    }',
  },
  {
    category: "database.io",
    name: "database.io: props end of file",
    dbml: 'Table users {\n                        name string [default: "Hello", ',
  },
  {
    category: "database.io",
    name: "database.io: default not null",
    dbml: "Table users {\n                    name string [default: not null]\n                }",
  },
  {
    category: "database.io",
    name: "database.io: default invalid type",
    dbml: "Table users {\n                    name string [default: ,]\n                }",
  },
  {
    category: "database.io",
    name: "database.io: default end of file",
    dbml: "Table users {\n                        name string [default:",
  },
  {
    category: "database.io",
    name: "database.io: ref prop invalid connector",
    dbml: "Table users {\n                name string [ref: . other.id]\n            }",
  },
  {
    category: "database.io",
    name: "database.io: ref prop invalid type",
    dbml: "Table users {\n                name string [ref: 'name' other.id]\n            }",
  },
  {
    category: "database.io",
    name: "database.io: note prop invalid type",
    dbml: "Table users {\n                name string [note: false]\n            }",
  },
  {
    category: "database.io",
    name: "database.io: note prop invalid syntax",
    dbml: 'Table users {\n                        name string [note "Someone"]\n                    }',
  },
  {
    category: "database.io",
    name: "database.io: check prop not an expression",
    dbml: "Table users {\n  age int [check: 'age > 0']\n}",
  },
  {
    category: "database.io",
    name: "database.io: table settings invalid not null",
    dbml: "Table users [not null] {\n                        name varchar(256)\n                        age int\n                    }",
  },
  {
    category: "database.io",
    name: "database.io: enum invalid comma",
    dbml: "Enum users {\n                BLOCKED,\n                DELETED\n            }",
  },
  {
    category: "database.io",
    name: "database.io: enum invalid pk prop",
    dbml: "Enum users {\n                BLOCKED [pk]\n                DELETED\n            }",
  },
  {
    category: "database.io",
    name: "database.io: enum invalid increment prop",
    dbml: "Enum users {\n                BLOCKED [increment]\n                DELETED\n            }",
  },
  {
    category: "database.io",
    name: "database.io: sticky note invalid single-quoted name",
    dbml: "Note 'single_line_note' {\n'This is a single line note'\n}",
  },
  {
    category: "database.io",
    name: "database.io: sticky note invalid backtick body",
    dbml: 'Note "quoted_note" {\n`This is a single line note`\n}',
  },
  {
    category: "database.io",
    name: "database.io: diagnostics unterminated table",
    dbml: "Table users {\n      id\n    ",
  },
  {
    category: "database.io",
    name: "database.io: diagnostics recovery across tables",
    dbml: "Table broken {\n      id\n    }\n\n    Table users {\n      id int\n    }\n\n    Table alsoBroken {\n      name\n    }",
  },
  {
    category: "database.io",
    name: "database.io: diagnostics lexer error recovery",
    dbml: "Table users {\n      id int @\n    }\n\n    Table posts {\n      id int\n    }",
  },
  {
    category: "database.io",
    name: "database.io: diagnostics message missing type",
    dbml: "Table users {\n        id\n      }",
  },
  {
    category: "database.io",
    name: "database.io: diagnostics message unexpected character",
    dbml: "Table users {\n        id int @\n      }",
  },
];

/**
 * `MALFORMED` entries `@dbml/core` 13.1.1 crashes on instead of rejecting: a
 * setting named `constructor` or `__proto__` reaches an `Object.prototype`
 * member in its own lookup tables (`i.push is not a function`). This package
 * reads such a name as any unknown word (see `prototype-names.test.ts`). The
 * differential test checks that core still crashes on them, so a fixed core
 * moves them back to an ordinary comparison; the benchmarks leave them out, so
 * no group times a crash as a rejection.
 */
export const CORE_CRASHES: ReadonlySet<string> = new Set(["column setting named constructor"]);

/** A `SEMANTIC` entry: valid syntax, rejected by `@dbml/core`'s validator or model with `code`. */
export type SemanticSample = Sample & {
  /** The `@dbml/core` error code it raises; `-1` for an error from its model, which has none. */
  code: number;
};

/**
 * Documents that parse, but that `@dbml/core` rejects as invalid: one
 * semantic error each, tagged with the code `@dbml/core` reports. `resolve()`
 * must report an error on each (`resolve.differential.test.ts`). Not part of
 * the parity goldens or the benchmarks.
 */
export const SEMANTIC: SemanticSample[] = [
  {
    name: "semantic: records row with too few values",
    category: "records",
    code: 3085,
    dbml: "Table users {\n  id int\n  name varchar\n}\n\nrecords users(id, name) {\n  1, 'Ann'\n  2\n}\n",
  },
  {
    name: "semantic: records row with too many values in a table",
    category: "records",
    code: 3085,
    dbml: "Table users {\n  id int\n  records {\n    1, 'extra'\n  }\n}\n",
  },
  {
    name: "semantic: records row naming an unknown enum value",
    category: "records",
    code: 4000,
    dbml: "enum status {\n  active\n}\n\nTable users {\n  id int\n  status status\n}\n\nrecords users(id, status) {\n  1, status.deleted\n}\n",
  },
  {
    name: "semantic: an import in a single document",
    category: "imports",
    code: 4001,
    dbml: "use * from './base'\n\nTable posts {\n  id int\n}\n",
  },
  {
    name: "semantic: dep edge given twice, its table spelled two ways",
    category: "deps",
    code: 5002,
    dbml: "Table a {\n  id int\n}\n\nTable b {\n  id int\n}\n\nDep: a -> b\nDep: public.a -> b\n",
  },
  {
    name: "semantic: metadata for a dep with no edges",
    category: "metadata",
    code: 4000,
    dbml: "Dep d {\n  note: 'x'\n}\n\nMetadata Dep d {\n  k: 1\n}\n",
  },
  {
    name: "semantic: dep to an unknown table",
    category: "deps",
    code: 4000,
    dbml: "Table orders {\n  id int\n}\n\nDep: orders -> order_facts\n",
  },
  {
    name: "semantic: dep to an unknown column",
    category: "deps",
    code: 4000,
    dbml: "Table orders {\n  id int\n}\n\nTable facts {\n  id int\n}\n\nDep: orders.total -> facts.id\n",
  },
  {
    name: "semantic: dep between an unknown schema-table and table-column",
    category: "deps",
    code: 4000,
    dbml: "Table facts {\n  id int\n}\n\nDep: raw.orders -> facts\n",
  },
  {
    name: "semantic: dep from a column to itself",
    category: "deps",
    code: 5003,
    dbml: "Table t {\n  id int\n}\n\nDep: t.id -> t.id\n",
  },
  {
    name: "semantic: dep block with two downstream tables",
    category: "deps",
    code: 5004,
    dbml: "Table a {\n  id int\n}\n\nTable b {\n  id int\n}\n\nTable c {\n  id int\n}\n\nDep fan_out {\n  a -> b\n  a -> c\n}\n",
  },
  {
    name: "semantic: dep block mixing table and column edges",
    category: "deps",
    code: 5006,
    dbml: "Table a {\n  id int\n}\n\nTable b {\n  id int\n}\n\nDep mixed {\n  a -> b\n  a.id -> b.id\n}\n",
  },
  {
    name: "semantic: dep edge given twice",
    category: "deps",
    code: 5002,
    dbml: "Table a {\n  id int\n}\n\nTable b {\n  id int\n}\n\nDep: a -> b\nDep: b <- a\n",
  },
  {
    name: "semantic: dep edge given inline and in a block",
    category: "deps",
    code: 5002,
    dbml: "Table a {\n  id int\n}\n\nTable b [dep: <- a] {\n  id int\n}\n\nDep: a -> b\n",
  },
  {
    name: "semantic: dep key given in the header and the body",
    category: "deps",
    code: 3100,
    dbml: "Table a {\n  id int\n}\n\nTable b {\n  id int\n}\n\nDep d [owner: 'x'] {\n  a -> b\n  owner: 'y'\n}\n",
  },
  {
    name: "semantic: dep note given twice",
    category: "deps",
    code: 3100,
    dbml: "Table a {\n  id int\n}\n\nTable b {\n  id int\n}\n\nDep d {\n  a -> b\n  note: 'x'\n  Note: 'y'\n}\n",
  },
  {
    name: "semantic: dep colour with two digits",
    category: "deps",
    code: 3101,
    dbml: "Table a {\n  id int\n}\n\nTable b {\n  id int\n}\n\nDep: a -> b [color: #12]\n",
  },
  {
    name: "semantic: column dep naming only a column",
    category: "deps",
    code: 4000,
    dbml: "Table s {\n  id int\n}\n\nTable t {\n  a int [dep: <- s]\n}\n",
  },
  {
    name: "semantic: table dep naming a column",
    category: "deps",
    code: 4000,
    dbml: "Table s {\n  id int\n}\n\nTable t [dep: <- s.id] {\n  a int\n}\n",
  },
  {
    name: "semantic: diagram view of an unknown table",
    category: "views",
    code: 4000,
    dbml: "Table a {\n  id int\n}\n\nDiagramView v {\n  Tables {\n    a\n    b\n  }\n}\n",
  },
  {
    name: "semantic: diagram view of an unknown note",
    category: "views",
    code: 4000,
    dbml: "Note todo {\n  'x'\n}\n\nDiagramView v {\n  Notes {\n    done\n  }\n}\n",
  },
  {
    name: "semantic: diagram view of a note in a schema",
    category: "views",
    code: 4000,
    dbml: "Note s.todo {\n  'x'\n}\n\nDiagramView v {\n  Notes {\n    todo\n  }\n}\n",
  },
  {
    name: "semantic: diagram view of an unknown table group",
    category: "views",
    code: 4000,
    dbml: "DiagramView v {\n  TableGroups {\n    g\n  }\n}\n",
  },
  {
    name: "semantic: diagram view of an unknown schema",
    category: "views",
    code: 4000,
    dbml: "Table s.a {\n  id int\n}\n\nDiagramView v {\n  Schemas {\n    t\n  }\n}\n",
  },
  {
    name: "semantic: diagram view listing a table twice",
    category: "views",
    code: 3097,
    dbml: "Table t {\n  id int\n}\n\nDiagramView v {\n  Tables {\n    t\n  }\n  Tables {\n    public.t\n  }\n}\n",
  },
  {
    name: "semantic: diagram view listing * twice",
    category: "views",
    code: 3097,
    dbml: "DiagramView v {\n  Tables {\n    *\n    *\n  }\n}\n",
  },
  {
    name: "semantic: diagram view defined twice",
    category: "views",
    code: 3003,
    dbml: "DiagramView overview {\n  *\n}\n\nDiagramView overview {\n  Tables {\n    *\n  }\n}\n",
  },
  {
    name: "semantic: metadata for an unknown table",
    category: "metadata",
    code: 4000,
    dbml: "Metadata Table users {\n  owner: 'x'\n}\n",
  },
  {
    name: "semantic: metadata for an unknown column",
    category: "metadata",
    code: 4000,
    dbml: "Table users {\n  id int\n}\n\nMetadata Column users.email {\n  pii: true\n}\n",
  },
  {
    name: "semantic: metadata for a column named without its table",
    category: "metadata",
    code: 4000,
    dbml: "Table users {\n  id int\n}\n\nMetadata Column id {\n  pii: true\n}\n",
  },
  {
    name: "semantic: metadata for an unnamed ref",
    category: "metadata",
    code: 4000,
    dbml: "Table a {\n  id int\n}\n\nTable b {\n  id int\n}\n\nRef: a.id > b.id\n\nMetadata Ref fk {\n  k: 1\n}\n",
  },
  {
    name: "semantic: metadata for a ref name used twice",
    category: "metadata",
    code: 4000,
    dbml: "Table a {\n  id int\n  x int\n}\n\nRef r: a.id > a.x\nRef r: a.x < a.id\n\nMetadata Ref r {\n  k: 1\n}\n",
  },
  {
    name: "semantic: metadata for a sticky note in a schema",
    category: "metadata",
    code: 4000,
    dbml: "Note s.todo {\n  'x'\n}\n\nMetadata Note todo {\n  k: 1\n}\n",
  },
  {
    name: "semantic: metadata key given twice",
    category: "metadata",
    code: 5012,
    dbml: "Table t {\n  id int\n}\n\nMetadata Table t {\n  owner: 'a'\n  Owner: 'b'\n}\n",
  },

  {
    name: "semantic: metadata header colour with four digits",
    category: "metadata",
    code: 5011,
    dbml: "Table t {\n  id int\n}\n\nMetadata Table t {\n  headercolor: #ffff\n}\n",
  },
  {
    name: "semantic: metadata custom colour with two digits",
    category: "metadata",
    code: 5011,
    dbml: "Table t {\n  id int\n}\n\nMetadata Table t {\n  accent: #12\n}\n",
  },
  // --- Names defined twice ---
  {
    name: "semantic: table defined twice",
    category: "names",
    code: 3003,
    dbml: "Table users {\n  id int\n}\n\nTable users {\n  id int\n}\n",
  },
  {
    name: "semantic: table defined twice, once with public",
    category: "names",
    code: 3003,
    dbml: "Table public.users {\n  id int\n}\n\nTable users {\n  id int\n}\n",
  },
  {
    name: "semantic: table alias used twice",
    category: "names",
    code: 3003,
    dbml: "Table users as U {\n  id int\n}\n\nTable posts as U {\n  id int\n}\n",
  },
  {
    name: "semantic: table alias is another table's name",
    category: "names",
    code: 3003,
    dbml: "Table users as posts {\n  id int\n}\n\nTable posts {\n  id int\n}\n",
  },
  {
    name: "semantic: enum defined twice",
    category: "names",
    code: 3003,
    dbml: "enum s.status {\n  active\n}\n\nenum s.status {\n  inactive\n}\n",
  },
  {
    name: "semantic: enum alias is another enum's name",
    category: "names",
    code: 3003,
    dbml: "enum status as kind {\n  a\n}\n\nenum kind {\n  b\n}\n",
  },
  {
    name: "semantic: enum value defined twice",
    category: "names",
    code: 3023,
    dbml: "enum status {\n  active\n  inactive\n  active\n}\n",
  },
  {
    name: "semantic: column defined twice",
    category: "names",
    code: 3023,
    dbml: "Table users {\n  id int [pk]\n  email varchar\n  id bigint\n}\n",
  },
  {
    name: "semantic: partial column defined twice",
    category: "names",
    code: 3023,
    dbml: "TablePartial stamps {\n  created_at timestamp\n  created_at date\n}\n",
  },
  {
    name: "semantic: table group defined twice",
    category: "names",
    code: 3003,
    dbml: "Table a {\n  id int\n}\n\nTable b {\n  id int\n}\n\nTableGroup g {\n  a\n}\n\nTableGroup g {\n  b\n}\n",
  },
  {
    name: "semantic: sticky note defined twice",
    category: "names",
    code: 3003,
    dbml: "Note todo {\n  'first'\n}\n\nNote todo {\n  'second'\n}\n",
  },
  {
    name: "semantic: sticky notes with the same name in two schemas",
    category: "names",
    code: -1,
    dbml: "Note s.todo {\n  'first'\n}\n\nNote todo {\n  'second'\n}\n",
  },
  {
    name: "semantic: table partial defined twice",
    category: "names",
    code: 3003,
    dbml: "TablePartial p {\n  a int\n}\n\nTablePartial p {\n  b int\n}\n",
  },
  {
    name: "semantic: project defined twice",
    category: "names",
    code: 3061,
    dbml: "Project one {\n  database_type: 'PostgreSQL'\n}\n\nProject two {\n  database_type: 'MySQL'\n}\n",
  },

  // --- Names that don't resolve ---
  {
    name: "semantic: ref to an unknown table",
    category: "references",
    code: 4000,
    dbml: "Table users {\n  id int\n}\n\nRef: users.id < posts.user_id\n",
  },
  {
    name: "semantic: ref to an unknown column",
    category: "references",
    code: 4000,
    dbml: "Table users {\n  id int\n}\n\nTable posts {\n  user_id int\n}\n\nRef: users.uid < posts.user_id\n",
  },
  {
    name: "semantic: ref to an unknown schema",
    category: "references",
    code: 4000,
    dbml: "Table users {\n  id int\n}\n\nRef: users.id < auth.users.id\n",
  },
  {
    name: "semantic: ref to a schema-qualified table without its schema",
    category: "references",
    code: 4000,
    dbml: "Table auth.users {\n  id int\n}\n\nTable posts {\n  user_id int\n}\n\nRef: posts.user_id > users.id\n",
  },
  {
    name: "semantic: ref through an alias with a schema",
    category: "references",
    code: 4000,
    dbml: "Table auth.users as U {\n  id int\n}\n\nTable posts {\n  user_id int\n}\n\nRef: posts.user_id > auth.U.id\n",
  },
  {
    name: "semantic: inline ref to an unknown table",
    category: "references",
    code: 4000,
    dbml: "Table posts {\n  id int\n  user_id int [ref: > users.id]\n}\n",
  },
  {
    name: "semantic: inline ref in an unused partial to an unknown table",
    category: "references",
    code: 4000,
    dbml: "TablePartial owned {\n  owner_id int [ref: > users.id]\n}\n",
  },
  {
    name: "semantic: ref to a column of a partial the table doesn't inject",
    category: "references",
    code: 4000,
    dbml: "TablePartial stamps {\n  created_at timestamp\n}\n\nTable t {\n  id int\n}\n\nTable u {\n  at timestamp\n}\n\nRef: t.created_at > u.at\n",
  },
  {
    name: "semantic: index on an unknown column",
    category: "references",
    code: 4000,
    dbml: "Table users {\n  id int\n  indexes {\n    (id, email) [unique]\n  }\n}\n",
  },
  {
    name: "semantic: partial index on a column only the table has",
    category: "references",
    code: 4000,
    dbml: "TablePartial p {\n  a int\n  indexes {\n    b\n  }\n}\n\nTable t {\n  b int\n  ~p\n}\n",
  },
  {
    name: "semantic: unknown partial injected",
    category: "references",
    code: 4000,
    dbml: "Table users {\n  id int\n  ~timestamps\n}\n",
  },
  {
    name: "semantic: partial injected by the wrong case",
    category: "references",
    code: 4000,
    dbml: "TablePartial stamps {\n  at timestamp\n}\n\nTable t {\n  id int\n  ~Stamps\n}\n",
  },
  {
    name: "semantic: table group member unknown",
    category: "references",
    code: 4000,
    dbml: "Table users {\n  id int\n}\n\nTableGroup core {\n  users\n  accounts\n}\n",
  },
  {
    name: "semantic: table group member written as an alias in public",
    category: "references",
    code: -1,
    dbml: "Table s.users as U {\n  id int\n}\n\nTableGroup g {\n  public.U\n}\n",
  },
  {
    name: "semantic: records for an unknown table",
    category: "references",
    code: 4000,
    dbml: "records users(id) {\n  1\n}\n",
  },
  {
    name: "semantic: records for an unknown column",
    category: "references",
    code: 4000,
    dbml: "Table users {\n  id int\n}\n\nrecords users(id, name) {\n  1, 'a'\n}\n",
  },
  {
    name: "semantic: records in a table for an unknown column",
    category: "references",
    code: 4000,
    dbml: "Table users {\n  id int\n  records (id, name) {\n    1, 'a'\n  }\n}\n",
  },
  {
    name: "semantic: default naming an unknown enum",
    category: "references",
    code: 4000,
    dbml: "Table users {\n  status varchar [default: status.active]\n}\n",
  },
  {
    name: "semantic: default naming an unknown enum value",
    category: "references",
    code: 4000,
    dbml: "enum status {\n  active\n}\n\nTable users {\n  status status [default: status.deleted]\n}\n",
  },

  // --- Refs ---
  {
    name: "semantic: ref with endpoints of different arity",
    category: "refs",
    code: 5007,
    dbml: "Table a {\n  x int\n  y int\n}\n\nTable b {\n  x int\n}\n\nRef: a.(x, y) > b.x\n",
  },
  {
    name: "semantic: ref from a column to itself",
    category: "refs",
    code: 5002,
    dbml: "Table a {\n  x int\n}\n\nRef: a.x > a.x\n",
  },
  {
    name: "semantic: ref to itself through an alias",
    category: "refs",
    code: 5002,
    dbml: "Table a as A {\n  x int\n}\n\nRef: a.x - A.x\n",
  },
  {
    name: "semantic: inline ref to its own column",
    category: "refs",
    code: 5002,
    dbml: "Table a {\n  x int [ref: > a.x]\n}\n",
  },
  {
    name: "semantic: two refs with the same endpoints",
    category: "refs",
    code: 5001,
    dbml: "Table a {\n  x int\n}\n\nTable b {\n  y int\n}\n\nRef: a.x > b.y\nRef: b.y < a.x\n",
  },
  {
    name: "semantic: a ref and an inline ref with the same endpoints",
    category: "refs",
    code: 5001,
    dbml: "Table a {\n  x int [ref: > b.y]\n}\n\nTable b {\n  y int\n}\n\nRef fk: a.x > b.y\n",
  },
  {
    name: "semantic: composite refs with the same columns in another order",
    category: "refs",
    code: 5001,
    dbml: "Table a {\n  x int\n  y int\n}\n\nTable b {\n  x int\n  y int\n}\n\nRef: a.(x, y) > b.(x, y)\nRef: a.(y, x) > b.(y, x)\n",
  },

  // --- Empty elements ---
  {
    name: "semantic: table with no columns",
    category: "empty",
    code: 3018,
    dbml: "Table empty {\n  Note: 'nothing yet'\n}\n",
  },
  {
    name: "semantic: table injecting a partial with no columns",
    category: "empty",
    code: 3018,
    dbml: "TablePartial p {\n  Note: 'no columns'\n}\n\nTable t {\n  ~p\n}\n",
  },
  {
    name: "semantic: enum with no values",
    category: "empty",
    code: 3033,
    dbml: "enum status {\n}\n",
  },

  // --- Settings ---
  {
    name: "semantic: column setting repeated",
    category: "settings",
    code: 3024,
    dbml: "Table t {\n  id int [pk, not null, pk]\n}\n",
  },
  {
    name: "semantic: pk and primary key on one column",
    category: "settings",
    code: 3024,
    dbml: "Table t {\n  id int [primary key, pk]\n}\n",
  },
  {
    name: "semantic: null and not null on one column",
    category: "settings",
    code: 5008,
    dbml: "Table t {\n  id int [null, not null]\n}\n",
  },
  {
    name: "semantic: custom column property repeated in another case",
    category: "settings",
    code: 3024,
    dbml: "Table t {\n  id int [owner: 'a', Owner: 'b']\n}\n",
  },
  {
    name: "semantic: table setting repeated",
    category: "settings",
    code: 3012,
    dbml: "Table t [headercolor: #fff, headercolor: #000] {\n  id int\n}\n",
  },
  {
    name: "semantic: enum value setting repeated",
    category: "settings",
    code: 3031,
    dbml: "enum e {\n  a [note: 'x', note: 'y']\n}\n",
  },
  {
    name: "semantic: ref action repeated",
    category: "settings",
    code: 3036,
    dbml: "Table a {\n  x int\n}\n\nTable b {\n  y int\n}\n\nRef: a.x > b.y [delete: cascade, DELETE: restrict]\n",
  },
  {
    name: "semantic: sticky note color repeated",
    category: "settings",
    code: 3050,
    dbml: "Note n [color: #fff, color: #000] {\n  'x'\n}\n",
  },
  {
    name: "semantic: index setting repeated",
    category: "settings",
    code: 3056,
    dbml: "Table t {\n  a int\n  indexes {\n    a [unique, unique]\n  }\n}\n",
  },
  {
    name: "semantic: index column repeated",
    category: "settings",
    code: 3057,
    dbml: "Table t {\n  a int\n  b int\n  indexes {\n    (a, b, a)\n  }\n}\n",
  },
  {
    name: "semantic: descending column in a primary key index",
    category: "settings",
    code: 3053,
    dbml: "Table t {\n  a int\n  b int\n  indexes {\n    (a [desc], b) [pk]\n  }\n}\n",
  },
  {
    name: "semantic: partial setting repeated",
    category: "settings",
    code: 3070,
    dbml: "TablePartial p [note: 'a', note: 'b'] {\n  a int\n}\n",
  },
  {
    name: "semantic: partial injected twice",
    category: "settings",
    code: 3074,
    dbml: "TablePartial p {\n  a int\n}\n\nTable t {\n  id int\n  ~p\n  ~p\n}\n",
  },
  {
    name: "semantic: check setting repeated",
    category: "settings",
    code: 3081,
    dbml: "Table t {\n  a int\n  checks {\n    `a > 0` [name: 'x', name: 'y']\n  }\n}\n",
  },
  {
    name: "semantic: records setting repeated",
    category: "settings",
    code: 3089,
    dbml: "Table t {\n  a int\n}\n\nrecords t(a) [example, example] {\n  1\n}\n",
  },
  {
    name: "semantic: table group setting repeated",
    category: "settings",
    code: 3098,
    dbml: "Table t {\n  id int\n}\n\nTableGroup g [color: #fff, color: #000] {\n  t\n}\n",
  },
  {
    name: "semantic: table note item repeated",
    category: "settings",
    code: 3046,
    dbml: "Table t {\n  id int\n  Note: 'a'\n  Note: 'b'\n}\n",
  },
  {
    name: "semantic: table group note item repeated",
    category: "settings",
    code: 3046,
    dbml: "Table t {\n  id int\n}\n\nTableGroup g {\n  t\n  Note: 'a'\n  Note {\n    'b'\n  }\n}\n",
  },

  // --- Colours ---
  {
    name: "semantic: table header colour with two digits",
    category: "colors",
    code: 3076,
    dbml: "Table t [headercolor: #12] {\n  id int\n}\n",
  },
  {
    name: "semantic: partial header colour with eight digits",
    category: "colors",
    code: 3068,
    dbml: "TablePartial p [headercolor: #11223344] {\n  a int\n}\n",
  },
  {
    name: "semantic: ref colour with letters",
    category: "colors",
    code: 3037,
    dbml: "Table a {\n  x int\n}\n\nTable b {\n  y int\n}\n\nRef: a.x > b.y [color: #3a5x]\n",
  },
  {
    name: "semantic: table group colour with four digits",
    category: "colors",
    code: 3099,
    dbml: "Table t {\n  id int\n}\n\nTableGroup g [color: #1234] {\n  t\n}\n",
  },
  {
    name: "semantic: custom property colour with two digits",
    category: "colors",
    code: 3025,
    dbml: "Table t {\n  id int [accent: #ff]\n}\n",
  },
  {
    name: "semantic: sticky note colour with five digits",
    category: "colors",
    code: 3051,
    dbml: "Note n [color: #12345] {\n  'x'\n}\n",
  },

  // --- Groups and records ---
  {
    name: "semantic: table in two groups",
    category: "groups",
    code: 5009,
    dbml: "Table t {\n  id int\n}\n\nTableGroup a {\n  t\n}\n\nTableGroup b {\n  t\n}\n",
  },
  {
    name: "semantic: table in two groups through its alias",
    category: "groups",
    code: 5009,
    dbml: "Table t as T {\n  id int\n}\n\nTableGroup a {\n  t\n}\n\nTableGroup b {\n  T\n}\n",
  },
  {
    name: "semantic: table listed twice in one group",
    category: "groups",
    code: 5009,
    dbml: "Table t {\n  id int\n}\n\nTableGroup a {\n  t\n  t\n}\n",
  },
  {
    name: "semantic: two records blocks for one table",
    category: "records",
    code: 3087,
    dbml: "Table t {\n  a int\n  records {\n    1\n  }\n}\n\nrecords t(a) {\n  2\n}\n",
  },
  {
    name: "semantic: records column listed twice",
    category: "records",
    code: 3086,
    dbml: "Table t {\n  a int\n}\n\nrecords t(a, a) {\n  1, 1\n}\n",
  },
];

/**
 * Records whose values draw warnings from `resolve()` (what `@dbml/core`'s
 * compiler reports as infos), and values just inside each rule, which draw
 * none. Outside `CORPUS`, so the AST golden doesn't move; each document
 * resolves with no errors. `resolve.differential.test.ts` holds the warnings
 * to `@dbml/core`'s infos, apart from `RECORDS_WARNING_DIFFERENCES`.
 */
export const RECORDS_WARNINGS: { name: string; dbml: string }[] = [
  {
    name: "not null without a default",
    dbml: `Table t {
  a int [not null]
  b int [not null, default: 0]
  c int [not null, increment]
  d serial [not null]
  e int [not null, default: null]
  f varchar [not null, default: 'null']
  g int [pk]
  h varchar [not null]
}
records t(a, b, c, d, e, f, g, h) {
  null, null, null, null, null, null, null, null
  1, , 3, 4, 5, 'x', 7, ''
  , 2, 3, 4, 5, 'x', 7, 'y'
  1, 2, 3, 4, 5, 'x', 7,
}
`,
  },
  {
    name: "numbers in integer and real columns",
    dbml: `Table t {
  i int
  b bigint
  r real
  d decimal(4,2)
  e decimal(3)
  n numeric(10)
  f float(53)
  m money
}
records t(i, b, r, d, e, n, f, m) {
  1, -2, 1.5, 12.34, 123, 1, 1, 1.5
  1.5, 'x', 'y', 123.456, 1.5, 1.5, 1.5, true
  -1.5, 1e3, -0.5, 1.50, -12, 12345678901, 0.5, 0.5
  0.5, 7, 1, 99.999, 999, -1.5, 1e21, 1e-7
  1, 2, 3, 0.5, 1234, 1, 2, 3
}
`,
  },
  {
    name: "booleans",
    dbml: `Table t {
  a bool
  b boolean
  c bit
}
records t(a, b, c) {
  true, false, 1
  0, 'yes', 'N'
  'maybe', 2, 'TRUE'
  'x', -1, 1.0
}
`,
  },
  {
    name: "dates and times in core's formats and ISO's",
    dbml: `Table t {
  d date
  t time
  s timestamp
}
records t(d, t, s) {
  '2020-01-31', '10:20:30', '2020-01-31 10:20:30'
  '1/2/2020', '10:20:30.123', '2020-01-31 10:20:30.123+05:00'
  '2 Jan 2020', '10:20:30Z', '2020-01-31T10:20'
  'Jan 2, 2020', '24:00:00', '2020-01-31T24:00'
  'jan 2, 2020', '10:20:30+05', '2020-01-31T10'
  '2020-02-30', '25:00:00', '2020'
  '2020-02-29', '10:61:00', '2020-01'
  '2021-02-29', 'T10', '2020-01-31T10:20:30.123456789'
  'soon', '10', '2020-01-31T10:20:30.1234567890123456789012345678901'
  1, true, '2020-01-31 10:20:30+5:30'
  '2020-13-01', '24:00:01', '2020-01-31T10:20:30Z'
}
`,
  },
  {
    name: "offsets, which Luxon reads by form, and year 0",
    dbml: `Table t {
  s timestamp
  d date
}
records t(s, d) {
  '2020-01-31 10:20:30Z', '0000-02-29'
  '2020-01-31 10:20:30z', '2/29/0000'
  '2020-01-31 10:20:30.123Z', '1900-02-29'
  '2020-01-31 10:20:30+0530', '2000-02-29'
  '2020-01-31 10:20:30+5', '2020-04-31'
  '2020-01-31 10:20:30+5:30', '2020-12-31'
  '2020-01-31T10:20:30+5', '2020-06-30'
  '2020-01-31T10:20:30+5:30', '2020-11-31'
  '2020-01-31T10:20:30+0530', '2020-01-01'
  '2020-01-31T10:20Z', '2020-01-01'
  '10:20:30+0530', '2020-01-01'
  '10:20:30+5', '2020-01-01'
  '10:20+5', '2020-01-01'
  '10:20+0530', '2020-01-01'
}
`,
  },
  {
    name: "dates ISO and core read differently",
    dbml: `Table t {
  s timestamp
}
records t(s) {
  '20200101T1000'
  '2020-W01-1'
  '2020-123'
  '2020-01-31T10:20:30,5'
  '+002020-01-01'
  '2020-01-31T10:20[Europe/Paris]'
}
`,
  },
  {
    name: "strings and their lengths",
    dbml: `Table t {
  a varchar(3)
  b char(2)
  c text(3)
  d varchar(max)
  e varchar(0)
  f varchar
  g varchar(3)[]
  h nvarchar(2)
}
records t(a, b, c, d, e, f, g, h) {
  'abc', 'ab', 'abc', 'abcdef', 'abcdef', 'abcdef', 'abcdef', 'ab'
  'abcd', 'abc', 'abcd', 'x', 'x', 1, 'x', 'éé'
  12345, true, 1.50, 'x', 'x', true, 'x', 'é'
  1e21, 123, 'ééé', 'x', 'x', 1.5, 'x', 'abc'
}
`,
  },
  {
    name: "enums",
    dbml: `Enum status {
  active
  "gone away"
}
Table t {
  a status
  b status [not null]
  c int
}
records t(a, b, c) {
  'active', status.active, 1
  'nope', 'gone away', 2
  status.active, null, 3
  1, '', 4
  true, 'active', 5
}
`,
  },
  {
    name: "signed booleans, hour 24 with a fraction, and true as an enum member",
    dbml: `Enum flag {
  "true"
  "no"
}
Table t {
  b bool
  s timestamp
  f flag
}
records t(b, s, f) {
  -0, '24:00:00.0001', true
  +1, '2020-01-01T24:00:00.0009', false
  0, '24:00:00.001', 'no'
  1.0, '2020-01-01T24:00:00.0010', 'true'
  +2, '2020-01-01', 'no'
}
`,
  },
  {
    name: "enum arrays",
    dbml: `Enum e {
  a
}
Table t {
  x e[]
  y e[2]
}
records t(x, y) {
  e.a, 'zz'
  1, 'a'
}
`,
  },
  {
    name: "a capitalized true or false as an enum member",
    dbml: `Enum f {
  true
}
Enum g {
  False
}
Table t {
  x f
  y g
}
records t(x, y) {
  True, False
}
`,
  },
  {
    name: "array and qualified types",
    dbml: `Table t {
  a int[]
  b varchar(3)[]
  c decimal(4,2)[]
  d s.int
  e "int"
}
records t(a, b, c, d, e) {
  'x', 'abcd', 123.456, 'x', 'x'
  1.5, 'ab', 1.5, 1.5, 1.5
}
`,
  },
  {
    name: "a qualified enum type",
    dbml: `Enum s.e {
  a
}
Table t {
  x s.e
}
records t(x) {
  'nope'
  1
  s.e.a
}
`,
  },
  {
    name: "a string in a date column next to an expression",
    dbml: `Table t {
  a date
  b int [not null]
}
records t(a, b) {
  \`now()\`, \`1 + 1\`
}
`,
  },
  {
    name: "primary keys",
    dbml: `Table a {
  id int [pk]
  v int
}
records a(id, v) {
  1, 1
  1, 2
  null, 3
  , 4
}
Table b {
  x int [pk]
  y int [pk]
}
records b(x, y) {
  1, 1
  1, 2
}
Table c {
  x int
  y int [default: 0]
  z int
  indexes {
    (x, y) [pk]
  }
}
records c(x, z) {
  1, 1
  1, 2
  null, 3
}
Table d {
  k int [pk, increment]
  v int
}
records d(k, v) {
  1, 1
  1, 2
}
Table e {
  k int [pk]
  j int [pk]
  v int
}
records e(v) {
  1
  2
}
Table f {
  k int [pk]
  v int
}
records f(v) {
}
`,
  },
  {
    name: "unique keys",
    dbml: `Table a {
  u int [unique]
  w int [unique, default: 7]
  x int
  y int
  e varchar
  indexes {
    (x, y) [unique]
    (x, \`lower(e)\`) [unique]
    \`lower(e)\` [unique]
  }
}
records a(u, x, y, e) {
  1, 1, 1, 'a'
  1, 1, 1, 'b'
  null, 2, 2, 'c'
  null, 3, null, 'd'
}
Table b {
  u varchar [unique]
  i int [unique]
  t bool [unique]
}
records b(u, i, t) {
  '1', 1, true
  1, '1', 1
  'a', 1.50, 'yes'
  'b', 1.5, 'y'
}
`,
  },
  {
    name: "foreign keys by operator",
    dbml: `Table a {
  id int [pk]
}
records a(id) {
  1
  2
}
Table b {
  id int [pk]
  one int [ref: - a.id]
  many int [ref: > a.id]
  few int [ref: < a.id]
  both int [ref: <> a.id]
}
records b(id, one, many, few, both) {
  1, 1, 1, 1, 1
  2, 9, 9, 9, 9
  3, null, null, null, null
}
Table c {
  id int [pk]
  a_id int
  x int
  y int
}
Ref: c.a_id - a.id
Ref: a.id < c.x
Ref: c.y <> a.id
records c(id, a_id, x, y) {
  1, 1, 1, 1
  2, 9, 9, 9
  3, null, null, null
}
`,
  },
  {
    name: "foreign keys that are optional",
    dbml: `Table a {
  id int [pk]
}
records a(id) {
  1
}
Table b {
  id int [pk]
  p int
  q int
  r int
}
Ref: b.p >? a.id
Ref: b.q ?> a.id
Ref: b.r ?<>? a.id
records b(id, p, q, r) {
  1, 9, 9, 9
  2, null, null, null
}
`,
  },
  {
    name: "foreign keys: composite, defaults, a partial, no records",
    dbml: `TablePartial owned {
  owner int [ref: > a.id]
}
Table a {
  id int [pk]
  x int
  y int
}
records a(id, x, y) {
  1, 1, 1
}
Table b {
  id int [pk]
  x int
  y int [default: 1]
  ~owned
}
Ref: b.(x, y) > a.(x, y)
records b(id, x, y) {
  1, 1, null
  2, 2, 1
}
Table n {
  id int [pk]
}
Table m {
  id int [pk]
  n_id int [ref: > n.id]
}
records m(id, n_id) {
  1, 5
}
Table s.n {
  id int [pk]
}
Table k {
  id int [pk]
  n_id int [ref: > s.n.id]
}
records k(id, n_id) {
  1, 5
}
`,
  },
  {
    name: "trailing empty fields in ref and primary key columns",
    dbml: `Table a {
  id int [pk]
}
Table b {
  id int [pk]
  a_id int [ref: > a.id]
}
Table c {
  x int
  id int [pk]
}
records a(id) {
  1
}
records b(id, a_id) {
  1, 1
  2,
  3,
}
records c(x, id) {
  1, 1
  2,
  3,
}
`,
  },
  {
    name: "keys on dates, enums and defaults",
    dbml: `Enum e {
  a
}
Table t {
  d date [pk]
  v e [unique]
  w varchar [unique, default: 1]
  x int [unique]
}
records t(d, v, x) {
  '2020-01-01', 'a', 1
  '1/1/2020', 'a', 2
}
Table u {
  k e [pk]
}
records u(k) {
  e.a
  e.a
}
`,
  },
];
