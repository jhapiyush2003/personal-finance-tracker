"""FinVault — personal savings and expense tracker. Run: python finance_tracker.py"""
import base64
import csv
import hashlib
import hmac
import io
import os
import re
import secrets
import sys
import time
from datetime import date, datetime, timezone
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Literal, Optional

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import db
import finance
import reports

if (os.environ.get("RENDER") or os.environ.get("VERCEL")) and not db.IS_PG:
    sys.exit("DATABASE_URL is not set. This host does not keep local files, so FinVault "
             "refuses to start without a PostgreSQL database.")

db.init_db()
app = FastAPI(title="FinVault", docs_url=None, redoc_url=None, openapi_url=None)
STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
COOKIE = "finvault_session"

DEFAULT_CATEGORIES = {
    "income": ["Salary", "Freelance", "Business", "Interest", "Gift", "Other"],
    "expense": ["Food", "Shopping", "Travel", "Education", "Entertainment", "Bills",
                "Healthcare", "Rent", "Other"],
    "savings": ["Savings Deposit", "Emergency Fund", "Investment", "Other"],
    "withdrawal": ["Savings Withdrawal", "Other"],
}


# ---------- security ----------

@app.middleware("http")
async def guard(request: Request, call_next):
    # Browsers will not let another site add this header without permission, which blocks CSRF.
    if (request.url.path.startswith("/api/") and request.method not in ("GET", "HEAD")
            and request.headers.get("x-requested-with") != "finvault"):
        return JSONResponse({"detail": "Request blocked."}, status_code=403)
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'")
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


def hash_password(password: str, salt: Optional[bytes] = None) -> str:
    salt = salt or secrets.token_bytes(16)
    key = hashlib.scrypt(password.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)
    return base64.b64encode(salt).decode() + "$" + base64.b64encode(key).decode()


def check_password(password: str, stored: str) -> bool:
    salt = base64.b64decode(stored.split("$")[0])
    return hmac.compare_digest(hash_password(password, salt), stored)


DUMMY_HASH = hash_password("not-a-real-password")


def require_strong(password: str):
    if len(password) < 8 or len(password) > 128 or not re.search(r"[A-Za-z]", password) or not re.search(r"\d", password):
        raise HTTPException(422, "Password needs at least 8 characters, with letters and numbers.")


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def start_session(request: Request, response: Response, c, user_id: int, remember: bool):
    token = secrets.token_urlsafe(32)
    lifetime = 30 * 86400 if remember else 86400
    now = int(time.time())
    c.execute("DELETE FROM fv_sessions WHERE expires_at < ?", (now,))
    c.execute("INSERT INTO fv_sessions (token_hash, user_id, expires_at) VALUES (?,?,?)",
              (token_hash(token), user_id, now + lifetime))
    secure = request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"
    response.set_cookie(COOKIE, token, max_age=lifetime if remember else None, httponly=True,
                        samesite="lax", secure=secure, path="/")


def current_user(request: Request) -> dict:
    token = request.cookies.get(COOKIE)
    if token:
        with db.connect() as c:
            user = c.one("SELECT u.* FROM fv_sessions s JOIN fv_users u ON u.id = s.user_id "
                         "WHERE s.token_hash = ? AND s.expires_at > ?", (token_hash(token), int(time.time())))
        if user:
            return user
    raise HTTPException(401, "Please sign in.")


# ---------- input helpers ----------

def paise(value, *, allow_zero=False, allow_negative=False, label="Amount") -> int:
    try:
        d = Decimal(str(value).strip().replace(",", ""))
        if not d.is_finite():
            raise InvalidOperation
        d = d.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    except (InvalidOperation, ValueError):
        raise HTTPException(422, f"{label} must be a number.")
    if abs(d) > Decimal("10000000000"):
        raise HTTPException(422, f"{label} is too large.")
    if d < 0 and not allow_negative:
        raise HTTPException(422, f"{label} cannot be negative.")
    if d == 0 and not allow_zero:
        raise HTTPException(422, f"{label} must be more than zero.")
    return int(d * 100)


def valid_date(value: str) -> str:
    try:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value or ""):
            raise ValueError
        d = date.fromisoformat(value)
    except ValueError:
        raise HTTPException(422, "Enter a valid date.")
    if not 1970 <= d.year <= 2100:
        raise HTTPException(422, "Year must be between 1970 and 2100.")
    return value


def valid_month(value: str) -> str:
    valid_date(f"{value}-01")
    return value


def text(value: Optional[str], limit: int) -> str:
    return re.sub(r"[\x00-\x1f\x7f]+", " ", value or "").strip()[:limit]


def all_rows(c, user_id):
    return c.all("SELECT * FROM fv_transactions WHERE user_id = ? ORDER BY date DESC, id DESC", (user_id,))


def public_tx(r):
    return {k: r[k] for k in ("id", "type", "amount", "category", "date", "description", "method", "goal_id")}


# ---------- accounts ----------

class Register(BaseModel):
    name: str = Field(max_length=80)
    email: str = Field(max_length=200)
    password: str = Field(max_length=128)


class Login(BaseModel):
    email: str = Field(max_length=200)
    password: str = Field(max_length=128)
    remember: bool = True


def profile(u):
    return {k: u[k] for k in ("name", "email", "opening_balance", "opening_savings", "default_target")}


@app.post("/api/auth/register")
def register(body: Register, request: Request, response: Response):
    name, email = text(body.name, 80), body.email.strip().lower()
    if not name:
        raise HTTPException(422, "Enter your name.")
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise HTTPException(422, "Enter a valid email address.")
    require_strong(body.password)
    with db.connect() as c:
        row = c.one("INSERT INTO fv_users (email, name, password_hash, created_at) VALUES (?,?,?,?) "
                    "ON CONFLICT (email) DO NOTHING RETURNING id",
                    (email, name, hash_password(body.password), datetime.now(timezone.utc).isoformat()))
        if not row:
            raise HTTPException(409, "An account with this email already exists.")
        start_session(request, response, c, row["id"], True)
    return {"ok": True}


@app.post("/api/auth/login")
def login(body: Login, request: Request, response: Response):
    email = body.email.strip().lower()
    now = int(time.time())
    # Failures are kept in the database so the limit holds across server instances and restarts.
    with db.connect() as c:
        c.execute("DELETE FROM fv_login_failures WHERE at < ?", (now - 900,))
        failures = c.one("SELECT COUNT(*) AS n FROM fv_login_failures WHERE email = ?", (email,))["n"]
        if failures >= 8:
            raise HTTPException(429, "Too many failed attempts. Try again in 15 minutes.")
        user = c.one("SELECT * FROM fv_users WHERE email = ?", (email,))
        ok = check_password(body.password, user["password_hash"] if user else DUMMY_HASH) and bool(user)
        if ok:
            c.execute("DELETE FROM fv_login_failures WHERE email = ?", (email,))
            start_session(request, response, c, user["id"], body.remember)
        else:
            c.execute("INSERT INTO fv_login_failures (email, at) VALUES (?,?)", (email, now))
    if not ok:  # raised after the block so the failure record is committed
        raise HTTPException(401, "Email or password is incorrect.")
    return {"ok": True}


@app.post("/api/auth/logout")
def logout(request: Request, response: Response):
    token = request.cookies.get(COOKIE)
    if token:
        with db.connect() as c:
            c.execute("DELETE FROM fv_sessions WHERE token_hash = ?", (token_hash(token),))
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@app.get("/api/me")
def me(user=Depends(current_user)):
    return profile(user)


class SettingsIn(BaseModel):
    name: Optional[str] = None
    opening_balance: Optional[str | float] = None
    opening_savings: Optional[str | float] = None
    default_target: Optional[str | float] = None


@app.put("/api/me")
def update_me(body: SettingsIn, user=Depends(current_user)):
    changes = {}
    if body.name is not None:
        changes["name"] = text(body.name, 80)
        if not changes["name"]:
            raise HTTPException(422, "Enter your name.")
    if body.opening_balance is not None:
        changes["opening_balance"] = paise(body.opening_balance, allow_zero=True, allow_negative=True,
                                           label="Opening balance")
    if body.opening_savings is not None:
        changes["opening_savings"] = paise(body.opening_savings, allow_zero=True, label="Opening savings")
    if body.default_target is not None:
        changes["default_target"] = paise(body.default_target, allow_zero=True, label="Savings target")
    if changes:
        with db.connect() as c:
            c.lock_user(user["id"])
            for key, value in changes.items():  # keys come from the fixed list above
                c.execute(f"UPDATE fv_users SET {key} = ? WHERE id = ?", (value, user["id"]))
            check_savings(c, user["id"])
    return {"ok": True}


class PasswordIn(BaseModel):
    current: str = Field(max_length=128)
    new: str = Field(max_length=128)


@app.put("/api/password")
def change_password(body: PasswordIn, request: Request, response: Response, user=Depends(current_user)):
    if not check_password(body.current, user["password_hash"]):
        raise HTTPException(422, "Current password is incorrect.")
    require_strong(body.new)
    with db.connect() as c:
        c.execute("UPDATE fv_users SET password_hash = ? WHERE id = ?", (hash_password(body.new), user["id"]))
        c.execute("DELETE FROM fv_sessions WHERE user_id = ?", (user["id"],))  # sign out other devices
        start_session(request, response, c, user["id"], True)
    return {"ok": True}


# ---------- transactions ----------

class TxIn(BaseModel):
    type: Literal["income", "expense", "savings", "withdrawal"]
    amount: str | float
    category: str = Field(max_length=60)
    date: str
    description: str = Field("", max_length=300)
    method: str = Field("", max_length=40)
    goal_id: Optional[int] = None
    client_key: Optional[str] = Field(None, max_length=64)


def check_savings(c, user_id):
    """Reject any change that would leave savings, or a goal, below zero."""
    user = c.one("SELECT * FROM fv_users WHERE id = ?", (user_id,))
    rows = all_rows(c, user_id)
    if finance.balances(user, rows)["savings"] < 0:
        raise HTTPException(422, "This would take your savings balance below zero.")
    goals = c.all("SELECT * FROM fv_goals WHERE user_id = ?", (user_id,))
    for g in goals:
        if goal_saved(g, rows) < 0:
            raise HTTPException(422, f"This would take the goal “{g['name']}” below zero.")
    if sum(g["starting"] for g in goals) > user["opening_savings"]:
        raise HTTPException(422, "Goals' “already saved” amounts add up to more than your opening savings "
                                 "balance. Raise it in Settings, or lower the amount.")


def clean_tx(c, user_id, body: TxIn):
    category = text(body.category, 40)
    if not category:
        raise HTTPException(422, "Choose a category.")
    goal_id = body.goal_id if body.type in ("savings", "withdrawal") else None
    if goal_id is not None and not c.one("SELECT id FROM fv_goals WHERE id = ? AND user_id = ?", (goal_id, user_id)):
        raise HTTPException(404, "Goal not found.")
    return (body.type, paise(body.amount), category, valid_date(body.date),
            text(body.description, 200) or category, text(body.method, 30), goal_id)


def remember_category(c, user_id, type_, name):
    if name not in DEFAULT_CATEGORIES[type_]:
        c.execute("INSERT INTO fv_categories (user_id, type, name) VALUES (?,?,?) "
                  "ON CONFLICT (user_id, type, name) DO NOTHING", (user_id, type_, name))


def insert_tx(c, user_id, values, client_key=None):
    row = c.one("INSERT INTO fv_transactions (user_id, type, amount, category, date, description, method, "
                "goal_id, client_key, created_at) VALUES (?,?,?,?,?,?,?,?,?,?) "
                "ON CONFLICT (user_id, client_key) DO NOTHING RETURNING id",
                (user_id, *values, client_key, datetime.now(timezone.utc).isoformat()))
    return row["id"] if row else None


@app.get("/api/transactions")
def list_transactions(user=Depends(current_user), start: str = Query("", alias="from"), to: str = "",
                      type: str = "", category: str = "", q: str = "", page: int = 1, size: int = 25):
    where, params = ["user_id = ?"], [user["id"]]
    for cond, value in (("date >= ?", start and valid_date(start)), ("date <= ?", to and valid_date(to)),
                        ("type = ?", type), ("category = ?", category)):
        if value:
            where.append(cond)
            params.append(value)
    if q.strip():
        like = "%" + q.strip().lower().replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"
        where.append("(lower(description) LIKE ? ESCAPE '!' OR lower(category) LIKE ? ESCAPE '!' "
                     "OR lower(method) LIKE ? ESCAPE '!')")
        params += [like] * 3
    with db.connect() as c:
        rows = c.all(f"SELECT * FROM fv_transactions WHERE {' AND '.join(where)} ORDER BY date DESC, id DESC",
                     params)
    size = min(max(size, 1), 200)
    pages = max(1, -(-len(rows) // size))
    page = min(max(page, 1), pages)
    shown = rows[(page - 1) * size: page * size]
    days = {r["date"] for r in shown}
    day_totals = {d: finance.totals([r for r in rows if r["date"] == d]) for d in days}
    return {"items": [public_tx(r) for r in shown], "total": len(rows), "page": page, "pages": pages,
            "size": size, "totals": finance.totals(rows), "day_totals": day_totals}


@app.post("/api/transactions")
def add_transaction(body: TxIn, user=Depends(current_user)):
    with db.connect() as c:
        c.lock_user(user["id"])
        values = clean_tx(c, user["id"], body)
        new_id = insert_tx(c, user["id"], values, body.client_key or None)
        if new_id is None:  # same form submitted twice
            return {"ok": True, "duplicate": True}
        remember_category(c, user["id"], body.type, values[2])
        check_savings(c, user["id"])
    return {"ok": True, "id": new_id}


@app.put("/api/transactions/{tx_id}")
def edit_transaction(tx_id: int, body: TxIn, user=Depends(current_user)):
    with db.connect() as c:
        c.lock_user(user["id"])
        values = clean_tx(c, user["id"], body)
        cur = c.execute("UPDATE fv_transactions SET type=?, amount=?, category=?, date=?, description=?, "
                        "method=?, goal_id=? WHERE id = ? AND user_id = ?", (*values, tx_id, user["id"]))
        if cur.rowcount == 0:
            raise HTTPException(404, "Transaction not found.")
        remember_category(c, user["id"], body.type, values[2])
        check_savings(c, user["id"])
    return {"ok": True}


@app.delete("/api/transactions/{tx_id}")
def delete_transaction(tx_id: int, user=Depends(current_user)):
    with db.connect() as c:
        c.lock_user(user["id"])
        cur = c.execute("DELETE FROM fv_transactions WHERE id = ? AND user_id = ?", (tx_id, user["id"]))
        if cur.rowcount == 0:
            raise HTTPException(404, "Transaction not found.")
        check_savings(c, user["id"])
    return {"ok": True}


# ---------- categories ----------

class CategoryIn(BaseModel):
    type: Literal["income", "expense", "savings", "withdrawal"]
    name: str = Field(max_length=60)


@app.get("/api/categories")
def categories(user=Depends(current_user)):
    with db.connect() as c:
        custom = c.all("SELECT * FROM fv_categories WHERE user_id = ? ORDER BY name", (user["id"],))
    return {t: {"all": DEFAULT_CATEGORIES[t] + [r["name"] for r in custom if r["type"] == t],
                "custom": [{"id": r["id"], "name": r["name"]} for r in custom if r["type"] == t]}
            for t in finance.TYPES}


@app.post("/api/categories")
def add_category(body: CategoryIn, user=Depends(current_user)):
    name = text(body.name, 40)
    if not name:
        raise HTTPException(422, "Enter a category name.")
    with db.connect() as c:
        remember_category(c, user["id"], body.type, name)
    return {"ok": True}


@app.delete("/api/categories/{cat_id}")
def delete_category(cat_id: int, user=Depends(current_user)):
    with db.connect() as c:
        c.execute("DELETE FROM fv_categories WHERE id = ? AND user_id = ?", (cat_id, user["id"]))
    return {"ok": True}


# ---------- summaries ----------

def target_for(c, user, month):
    row = c.one("SELECT amount FROM fv_targets WHERE user_id = ? AND month = ?", (user["id"], month))
    return (row["amount"], True) if row else (user["default_target"], False)


@app.get("/api/summary")
def summary(month: str, user=Depends(current_user)):
    valid_month(month)
    with db.connect() as c:
        rows = all_rows(c, user["id"])
        target, custom_target = target_for(c, user, month)
        budgets = c.all("SELECT category, amount FROM fv_budgets WHERE user_id = ? ORDER BY category", (user["id"],))
        series = []
        for i in range(-5, 1):
            m = finance.shift_month(month, i)
            t = finance.totals([r for r in rows if r["date"][:7] == m])
            upto = finance.balances(user, [r for r in rows if r["date"][:7] <= m])
            series.append({"month": m, "target": target_for(c, user, m)[0], **t, **upto})
    in_month = [r for r in rows if r["date"][:7] == month]
    cats = finance.by_category(in_month)
    spent = {x["category"]: x["amount"] for x in cats}
    daily = {}
    for r in in_month:
        if r["type"] == "savings":
            daily[r["date"]] = daily.get(r["date"], 0) + r["amount"]
    return {
        "month": month,
        "current": series[-1],
        "previous": series[-2],
        "categories": cats,
        "highest": cats[0] if cats else None,
        "lowest": cats[-1] if len(cats) > 1 else None,
        "series": series,
        "target": target,
        "target_is_custom": custom_target,
        "saved_toward_target": series[-1]["deposits"] - series[-1]["withdrawals"],
        "daily_savings": daily,
        "budgets": [{**b, "spent": spent.get(b["category"], 0)} for b in budgets],
        "recent": [public_tx(r) for r in in_month[:5]],
    }


@app.get("/api/lifetime")
def lifetime(user=Depends(current_user)):
    with db.connect() as c:
        rows = all_rows(c, user["id"])
    return {**finance.totals(rows), **finance.balances(user, rows),
            "months": sorted({r["date"][:7] for r in rows}, reverse=True)}


@app.get("/api/history")
def history(granularity: Literal["weekly", "monthly", "yearly"] = "monthly", start: str = Query("", alias="from"),
            to: str = "", type: str = "", category: str = "", user=Depends(current_user)):
    start, to = start and valid_date(start), to and valid_date(to)
    with db.connect() as c:
        rows = all_rows(c, user["id"])
    rows = [r for r in rows if (not start or r["date"] >= start) and (not to or r["date"] <= to)
            and (not type or r["type"] == type) and (not category or r["category"] == category)]
    return finance.group_periods(rows, granularity)


# ---------- targets, budgets, goals ----------

class AmountIn(BaseModel):
    amount: str | float


@app.put("/api/targets/{month}")
def set_target(month: str, body: AmountIn, user=Depends(current_user)):
    valid_month(month)
    value = paise(body.amount, allow_zero=True, label="Target")
    with db.connect() as c:
        c.execute("INSERT INTO fv_targets (user_id, month, amount) VALUES (?,?,?) "
                  "ON CONFLICT (user_id, month) DO UPDATE SET amount = excluded.amount", (user["id"], month, value))
    return {"ok": True}


class BudgetIn(BaseModel):
    category: str = Field(max_length=60)
    amount: str | float


@app.put("/api/budgets")
def set_budget(body: BudgetIn, user=Depends(current_user)):
    category = text(body.category, 40)
    if not category:
        raise HTTPException(422, "Choose a category.")
    with db.connect() as c:
        c.execute("INSERT INTO fv_budgets (user_id, category, amount) VALUES (?,?,?) "
                  "ON CONFLICT (user_id, category) DO UPDATE SET amount = excluded.amount",
                  (user["id"], category, paise(body.amount, label="Limit")))
    return {"ok": True}


@app.delete("/api/budgets")
def delete_budget(category: str, user=Depends(current_user)):
    with db.connect() as c:
        c.execute("DELETE FROM fv_budgets WHERE user_id = ? AND category = ?", (user["id"], category))
    return {"ok": True}


class GoalIn(BaseModel):
    name: str = Field(max_length=100)
    target: str | float
    starting: str | float = 0
    target_date: Optional[str] = None
    archived: bool = False


def goal_saved(goal, rows):
    moved = sum(r["amount"] if r["type"] == "savings" else -r["amount"]
                for r in rows if r["goal_id"] == goal["id"] and r["type"] in ("savings", "withdrawal"))
    return goal["starting"] + moved


def clean_goal(body: GoalIn):
    name = text(body.name, 60)
    if not name:
        raise HTTPException(422, "Name your goal.")
    return (name, paise(body.target, label="Target"), paise(body.starting or 0, allow_zero=True, label="Already saved"),
            valid_date(body.target_date) if body.target_date else None, int(body.archived))


@app.get("/api/goals")
def goals(user=Depends(current_user)):
    with db.connect() as c:
        items = c.all("SELECT * FROM fv_goals WHERE user_id = ? ORDER BY archived, id", (user["id"],))
        rows = all_rows(c, user["id"])
    return [{"id": g["id"], "name": g["name"], "target": g["target"], "starting": g["starting"],
             "target_date": g["target_date"], "archived": bool(g["archived"]), "saved": goal_saved(g, rows)}
            for g in items]


@app.post("/api/goals")
def add_goal(body: GoalIn, user=Depends(current_user)):
    with db.connect() as c:
        c.lock_user(user["id"])
        c.execute("INSERT INTO fv_goals (user_id, name, target, starting, target_date, archived) VALUES (?,?,?,?,?,?)",
                  (user["id"], *clean_goal(body)))
        check_savings(c, user["id"])
    return {"ok": True}


@app.put("/api/goals/{goal_id}")
def edit_goal(goal_id: int, body: GoalIn, user=Depends(current_user)):
    with db.connect() as c:
        c.lock_user(user["id"])
        cur = c.execute("UPDATE fv_goals SET name=?, target=?, starting=?, target_date=?, archived=? "
                        "WHERE id = ? AND user_id = ?", (*clean_goal(body), goal_id, user["id"]))
        if cur.rowcount == 0:
            raise HTTPException(404, "Goal not found.")
        check_savings(c, user["id"])
    return {"ok": True}


@app.delete("/api/goals/{goal_id}")
def delete_goal(goal_id: int, user=Depends(current_user)):
    with db.connect() as c:
        c.execute("DELETE FROM fv_goals WHERE id = ? AND user_id = ?", (goal_id, user["id"]))
    return {"ok": True}


# ---------- export / import ----------

def export_range(rows, start, to):
    start = valid_date(start) if start else min((r["date"] for r in rows), default=date.today().isoformat())
    to = valid_date(to) if to else max([r["date"] for r in rows] + [date.today().isoformat()])
    if start > to:
        raise HTTPException(422, "The start date is after the end date.")
    return start, to


def download(data: bytes, media: str, filename: str):
    return Response(data, media_type=media, headers={"Content-Disposition": f'attachment; filename="{filename}"'})


@app.get("/api/export.{fmt}")
def export(fmt: Literal["csv", "pdf"], start: str = Query("", alias="from"), to: str = "",
           user=Depends(current_user)):
    with db.connect() as c:
        rows = all_rows(c, user["id"])
    start, to = export_range(rows, start, to)
    name = f"finvault_{start}_to_{to}.{fmt}"
    if fmt == "csv":
        chosen = sorted((r for r in rows if start <= r["date"] <= to), key=lambda r: (r["date"], r["id"]))
        return download(reports.build_csv(chosen), "text/csv; charset=utf-8", name)
    return download(reports.build_pdf(user, rows, start, to), "application/pdf", name)


class ImportIn(BaseModel):
    csv: str = Field(max_length=2_000_000)


OLD_CATEGORIES = {"Transport": "Travel", "Health": "Healthcare"}
IMPORT_TYPES = {"income": "income", "expense": "expense", "savings deposit": "savings",
                "savings withdrawal": "withdrawal"}


@app.post("/api/import")
def import_csv(body: ImportIn, user=Depends(current_user)):
    """Accepts the old tracker's export and FinVault's own. All rows import, or none do."""
    reader = csv.DictReader(io.StringIO(body.csv.lstrip("\ufeff")))
    fields = set(reader.fieldnames or [])
    if not {"Date", "Type", "Category", "Amount"} <= fields:
        raise HTTPException(422, "The file needs Date, Type, Category and Amount columns.")
    source_id = "Transaction ID" if "Transaction ID" in fields else "ID"
    added = skipped = 0
    with db.connect() as c:
        c.lock_user(user["id"])
        for line, row in enumerate(reader, start=2):
            type_ = IMPORT_TYPES.get((row.get("Type") or "").strip().lower())
            if not type_:
                raise HTTPException(422, f"Line {line}: unknown type.")
            category = text(row.get("Category"), 40) or "Other"
            category = OLD_CATEGORIES.get(category, category)
            try:
                tx = TxIn(type=type_, amount=row.get("Amount") or "", category=category, date=(row.get("Date") or "").strip(),
                          description=text(row.get("Description") or row.get("Title"), 200),
                          method=text(row.get("Payment method"), 30))
                values = clean_tx(c, user["id"], tx)
            except HTTPException as e:
                raise HTTPException(422, f"Line {line}: {e.detail}")
            # Importing the same file again adds nothing.
            key = "imp-" + hashlib.sha256("|".join(
                [row.get(source_id) or str(line), *map(str, values[:5])]).encode()).hexdigest()[:40]
            if insert_tx(c, user["id"], values, key):
                remember_category(c, user["id"], type_, values[2])
                added += 1
            else:
                skipped += 1
        check_savings(c, user["id"])
    return {"added": added, "skipped": skipped}


# ---------- frontend ----------

app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.get("/")
def index():
    return FileResponse(os.path.join(STATIC, "index.html"), headers={"Cache-Control": "no-cache"})


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", 8000)))
