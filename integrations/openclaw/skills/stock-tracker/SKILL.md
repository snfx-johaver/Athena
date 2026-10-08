---
name: stock-tracker
description: Track current stock prices and bounded market context with the read-only stock_quote tool. Use for price, daily move, range, volume, or 52-week context.
compatibility: Requires the SNFX Market Data OpenClaw plugin and stock_quote tool.
metadata: {"owner":"SNFX","version":"1.0.0","agent":"aureus"}
---

# Stock tracker

Use `stock_quote` whenever AUREUS needs a current stock price or market range.

1. Pass only the requested ticker symbol. Default to `MSFT` only when the user asks for the configured AUREUS tracker without naming another symbol.
2. Report the source timestamp and currency beside the price.
3. Include daily absolute and percentage change when available.
4. Say explicitly when the quote is unavailable or incomplete. Never estimate a missing price.
5. Treat the result as market information, not a recommendation. Relate it to concentration, downside, or opportunity only when the user asks for analysis.
6. This skill is read-only. Never claim it placed, changed, or cancelled an order.
