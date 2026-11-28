# Expenses Dashboard

Live query of all Q3 and Q4 Markdown tables in this folder with amount >= $150:

```md-table-query
FROM .
WHERE Amount >= 150
SELECT Item, Category, Owner, Amount, Date, _file
SORT Amount DESC
```
