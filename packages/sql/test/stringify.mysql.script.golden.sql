\u db
\C utf8mb4
DO 1\g
DO 2\G
\g
DELIMITER $$ -- end
DO 3$$
DELIMITER ;
query_attributes a 1
\W
DO 4;
---
\u db
\C utf8mb4
DO
  1\g
DO
  2\G
\g
DELIMITER $$ -- end
DO
  3$$
DELIMITER ;
query_attributes a 1
\W
DO
  4;
