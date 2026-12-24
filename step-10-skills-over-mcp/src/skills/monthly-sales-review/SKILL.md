---
name: monthly-sales-review
description: Prepare a monthly sales review from the company's own sales data, with a chart, the month's orders and a short written summary with recommendations. Use when the user asks for a monthly review or report, how last month went, or what to raise in a sales meeting. Not for one single figure or one order.
metadata:
  version: "1.0.0"
---

# Monthly sales review

Prepare a one-page review of one month for a sales manager. Every step only reads data. Nothing here saves or changes anything.

## 1. Settle the month

- If the user names no month, review the last full month (`period: "last_month"`).
- For another month, use `period: "custom"` with its first and last day.
- If the user asks for the current month, say that it isn't finished and that its numbers will still grow.

## 2. Get the numbers, in this order

1. **Trend, with the chart.** Call `get_sales_summary` with `groupBy: "month"` for the review month and the two months before it (`period: "last_3_months"` when the review month is the last full month). This is the one chart of the review: its buttons already switch to products and customers.
2. **What sold, and who bought.** Call `answer_business_question` twice for the review month only, with `question: "top_products"` and then `question: "best_customers"`, `limit: 5`. It has no screen, so the chat doesn't fill up with charts.
3. **The orders, with the table.** Call `list_orders` for the review month with `limit: 10`. Look for orders marked `large`. The list is newest first and shows one page, so say "among the latest 10 orders", never "the largest order of the month".

If the review month has no sales, stop here. Say so, and name the latest month in the answer that has some.

## 3. Compare with the company's own targets

- If this server offers the `company-playbook` skill, load it. If your app can't load skills, call `get_company_playbook` instead.
- Compare the month with the targets saved there. If none is saved, say "no target is set" and leave the comparison out. Never make up a target.

## 4. Write the review

Follow `references/summary-template.md`. If you can't open it, use these parts: headline, what changed, what is behind it, what to watch, recommendations.

## Rules

- Take every figure from a tool's answer from this conversation. If a figure isn't there, leave it out.
- Totals come from the tool (`totals`), never from adding up rows yourself. You may work out a difference or a percentage between two figures if you show both.
- Give amounts in the currency the tool returns.
- Say what the data shows and what is only your guess. The data says what was sold, not why.
- If the app shows the chart and the table, comment on them and don't repeat their rows.
- A recommendation is a suggestion for a person. Don't place an order or change a setting because of this review.
