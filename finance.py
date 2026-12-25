"""Financial rules, in one place. All amounts are integer paise.

Net savings        = income - expenses
Available balance  = opening balance + income - expenses - savings deposits + savings withdrawals
Savings balance    = opening savings + savings deposits - savings withdrawals
Savings deposits and withdrawals only move your own money; they are never income or expense.
"""
import calendar
from datetime import date, timedelta

TYPES = ("income", "expense", "savings", "withdrawal")


def month_bounds(month: str):
    y, m = int(month[:4]), int(month[5:7])
    return f"{month}-01", f"{month}-{calendar.monthrange(y, m)[1]:02d}"


def shift_month(month: str, delta: int) -> str:
    y, m = int(month[:4]), int(month[5:7])
    i = y * 12 + (m - 1) + delta
    return f"{i // 12:04d}-{i % 12 + 1:02d}"


def totals(rows):
    t = {k: 0 for k in TYPES}
    count = {k: 0 for k in TYPES}
    for r in rows:
        t[r["type"]] += r["amount"]
        count[r["type"]] += 1
    net = t["income"] - t["expense"]
    return {
        "income": t["income"],
        "expense": t["expense"],
        "deposits": t["savings"],
        "withdrawals": t["withdrawal"],
        "net_savings": net,
        "savings_rate": round(net * 100 / t["income"], 1) if t["income"] else None,
        "deposit_rate": round(t["savings"] * 100 / t["income"], 1) if t["income"] else None,
        "count": len(rows),
        "income_count": count["income"],
        "expense_count": count["expense"],
    }


def balances(user, rows):
    t = totals(rows)
    moved = t["deposits"] - t["withdrawals"]
    return {
        "available": user["opening_balance"] + t["net_savings"] - moved,
        "savings": user["opening_savings"] + moved,
    }


def by_category(rows, type_="expense"):
    out = {}
    for r in rows:
        if r["type"] == type_:
            out[r["category"]] = out.get(r["category"], 0) + r["amount"]
    return sorted(({"category": k, "amount": v} for k, v in out.items()),
                  key=lambda x: (-x["amount"], x["category"]))


def period_key(day: str, granularity: str):
    """Return (sort key, label, first day, last day) of the period containing `day`."""
    d = date.fromisoformat(day)
    if granularity == "weekly":
        start = d - timedelta(days=d.weekday())
        end = start + timedelta(days=6)
        return start.isoformat(), f"{start:%d %b} – {end:%d %b %Y}", start.isoformat(), end.isoformat()
    if granularity == "yearly":
        return day[:4], day[:4], f"{day[:4]}-01-01", f"{day[:4]}-12-31"
    month = day[:7]
    first, last = month_bounds(month)
    return month, f"{d:%b %Y}", first, last


def group_periods(rows, granularity):
    groups = {}
    for r in rows:
        key, label, first, last = period_key(r["date"], granularity)
        groups.setdefault(key, (label, first, last, []))[3].append(r)
    return [{"key": k, "label": v[0], "from": v[1], "to": v[2], **totals(v[3])}
            for k, v in sorted(groups.items(), reverse=True)]
