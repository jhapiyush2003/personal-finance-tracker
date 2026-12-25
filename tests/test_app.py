"""End-to-end API tests. Run: python -m pytest -q   (uses a temporary SQLite file,
or PostgreSQL if DATABASE_URL points at a disposable database)."""
import csv
import io
import os
import sys
import tempfile
import uuid

os.environ.setdefault("FINVAULT_DB", os.path.join(tempfile.mkdtemp(), "test.db"))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastapi.testclient import TestClient  # noqa: E402

import finance_tracker as app_module  # noqa: E402
import reports  # noqa: E402

H = {"X-Requested-With": "finvault"}


def client():
    c = TestClient(app_module.app)
    c.headers.update(H)
    return c


def new_user(name="Asha Rao"):
    c, email = client(), f"{uuid.uuid4().hex}@example.com"
    assert c.post("/api/auth/register", json={"name": name, "email": email, "password": "secret123"}).status_code == 200
    return c, email


def add(c, type_, amount, day, category="Other", **extra):
    r = c.post("/api/transactions", json={"type": type_, "amount": amount, "date": day, "category": category, **extra})
    assert r.status_code == 200, r.text
    return r.json()


def test_calculation_rules_and_history():
    c, _ = new_user()
    assert c.put("/api/me", json={"opening_balance": "10000", "opening_savings": "5000", "default_target": "3000"}).status_code == 200
    add(c, "income", "50000", "2026-11-01", "Salary")
    add(c, "expense", "20000", "2026-11-05", "Rent")
    add(c, "savings", "5000", "2026-11-10", "Savings Deposit")
    add(c, "income", "60000.10", "2026-12-01", "Salary")
    add(c, "expense", "1000.20", "2026-12-02", "Food")
    add(c, "expense", "499.90", "2026-12-03", "Travel")
    add(c, "savings", "10000", "2026-12-04", "Savings Deposit")
    add(c, "withdrawal", "2000", "2026-12-05", "Savings Withdrawal")

    s = c.get("/api/summary?month=2026-12").json()
    cur, prev = s["current"], s["previous"]
    assert (cur["income"], cur["expense"], cur["deposits"], cur["withdrawals"]) == (6000010, 150010, 1000000, 200000)
    assert cur["net_savings"] == 6000010 - 150010            # deposits are not expenses
    assert prev["available"] == (10000 + 50000 - 20000 - 5000) * 100
    assert cur["available"] == prev["available"] + cur["net_savings"] - 1000000 + 200000
    assert cur["savings"] == (5000 + 5000 + 10000 - 2000) * 100
    assert s["highest"]["category"] == "Food" and s["lowest"]["category"] == "Travel"
    assert s["saved_toward_target"] == 800000 and s["target"] == 300000
    assert cur["savings_rate"] == round(cur["net_savings"] * 100 / cur["income"], 1)
    life = c.get("/api/lifetime").json()
    assert life["income"] == 11000010 and life["expense"] == 2150010 and life["deposits"] == 1500000

    years = c.get("/api/history?granularity=yearly").json()
    assert len(years) == 1 and years[0]["income"] == life["income"]
    assert [m["key"] for m in c.get("/api/history?granularity=monthly").json()] == ["2026-12", "2026-11"]
    assert sum(w["expense"] for w in c.get("/api/history?granularity=weekly").json()) == life["expense"]

    c.put("/api/targets/2026-12", json={"amount": "9000"})
    assert c.get("/api/summary?month=2026-12").json()["target"] == 900000
    assert c.get("/api/summary?month=2026-11").json()["target"] == 300000


def test_edit_delete_search_filter_and_custom_category():
    c, _ = new_user()
    tx = add(c, "expense", "250", "2026-12-10", "Pet Care", description="Dog food 100% organic", method="UPI")["id"]
    add(c, "expense", "90", "2026-12-11", "Food")
    assert "Pet Care" in c.get("/api/categories").json()["expense"]["all"]
    assert c.get("/api/transactions?q=organic").json()["total"] == 1
    assert c.get("/api/transactions?q=100%25").json()["total"] == 1
    assert c.get("/api/transactions?q=_og").json()["total"] == 0      # wildcards are literal
    assert c.get("/api/transactions?category=Food").json()["total"] == 1
    assert c.get("/api/transactions?from=2026-12-11&to=2026-12-31").json()["total"] == 1
    assert c.put(f"/api/transactions/{tx}", json={"type": "expense", "amount": "300", "category": "Food",
                                                  "date": "2026-12-12"}).status_code == 200
    assert c.get("/api/transactions").json()["items"][0]["amount"] == 30000
    assert c.delete(f"/api/transactions/{tx}").status_code == 200
    assert c.get("/api/transactions").json()["total"] == 1


def test_bad_input_is_rejected_and_double_submit_ignored():
    c, _ = new_user()
    base = {"type": "expense", "amount": "10", "category": "Food", "date": "2026-12-01"}
    for change in ({"amount": "0"}, {"amount": "-5"}, {"amount": "abc"}, {"amount": "NaN"}, {"amount": "1e30"},
                   {"date": "2026-02-30"}, {"date": ""}, {"category": "  "}, {"type": "transfer"}):
        assert c.post("/api/transactions", json={**base, **change}).status_code == 422, change
    for _ in range(2):
        assert c.post("/api/transactions", json={**base, "client_key": "abc"}).status_code == 200
    assert c.get("/api/transactions").json()["total"] == 1


def test_savings_and_goals_cannot_go_negative():
    c, _ = new_user()
    body = {"type": "withdrawal", "amount": "1", "category": "Savings Withdrawal", "date": "2026-12-01"}
    assert c.post("/api/transactions", json=body).status_code == 422
    assert c.post("/api/goals", json={"name": "Laptop", "target": "90000", "starting": "10"}).status_code == 422
    assert c.post("/api/goals", json={"name": "Laptop", "target": "90000"}).status_code == 200
    goal = c.get("/api/goals").json()[0]["id"]
    deposit = add(c, "savings", "5000", "2026-12-01", "Savings Deposit", goal_id=goal)["id"]
    add(c, "savings", "5000", "2026-12-01", "Savings Deposit")
    assert c.get("/api/goals").json()[0]["saved"] == 500000
    assert c.post("/api/transactions", json={**body, "amount": "6000", "goal_id": goal}).status_code == 422
    add(c, "withdrawal", "4000", "2026-12-02", "Savings Withdrawal", goal_id=goal)
    assert c.delete(f"/api/transactions/{deposit}").status_code == 422   # would leave the goal negative
    assert c.get("/api/goals").json()[0]["saved"] == 100000
    assert c.delete(f"/api/goals/{goal}").status_code == 200
    assert c.get("/api/transactions").json()["total"] == 3               # history survives the goal


def test_accounts_are_private_and_data_survives_logout():
    a, email = new_user("Asha")
    b, _ = new_user("Bala")
    tx = add(a, "income", "100", "2026-12-01", "Salary")["id"]
    assert b.get("/api/transactions").json()["total"] == 0
    assert b.delete(f"/api/transactions/{tx}").status_code == 404
    assert b.put(f"/api/transactions/{tx}", json={"type": "income", "amount": "1", "category": "Salary",
                                                  "date": "2026-12-01"}).status_code == 404
    old_token = a.cookies.get(app_module.COOKIE)
    a.post("/api/auth/logout")
    assert a.get("/api/transactions").status_code == 401
    stolen = client()
    stolen.cookies.set(app_module.COOKIE, old_token)
    assert stolen.get("/api/me").status_code == 401                      # logout kills the session
    again = client()                                                     # "returns later"
    assert again.post("/api/auth/login", json={"email": email.upper(), "password": "secret123"}).status_code == 200
    assert again.get("/api/transactions").json()["total"] == 1
    assert client().post("/api/auth/login", json={"email": email, "password": "wrong1234"}).status_code == 401
    bare = TestClient(app_module.app)
    assert bare.post("/api/auth/login", json={"email": email, "password": "secret123"}).status_code == 403


def test_password_change_and_lockout():
    c, email = new_user()
    assert c.put("/api/password", json={"current": "nope", "new": "another123"}).status_code == 422
    assert c.put("/api/password", json={"current": "secret123", "new": "another123"}).status_code == 200
    assert c.get("/api/me").status_code == 200
    other = client()
    codes = [other.post("/api/auth/login", json={"email": email, "password": "bad12345"}).status_code for _ in range(9)]
    assert codes == [401] * 8 + [429]


def test_csv_pdf_and_import():
    c, _ = new_user("Zoë <O'Brien> & co")
    add(c, "income", "125000", "2026-11-30", "Salary", description="=HYPERLINK(\"x\")")
    add(c, "expense", "1234.5", "2026-12-15", "Food", description="Dinner, with \"friends\" <b>₹</b>\nnew line")
    r = c.get("/api/export.csv")
    assert r.headers["content-disposition"].startswith("attachment")
    rows = list(csv.reader(io.StringIO(r.content.decode("utf-8-sig"))))
    assert rows[0] == ["Transaction ID", "Date", "Type", "Category", "Description", "Amount", "Payment method"]
    assert [x[5] for x in rows[1:]] == ["125000.00", "1234.50"] and rows[1][4].startswith("'=")
    assert len(list(csv.reader(io.StringIO(c.get("/api/export.csv?from=2026-12-01&to=2026-12-31")
                                           .content.decode("utf-8-sig"))))) == 2
    for query in ("", "?from=2026-12-01&to=2026-12-31", "?from=2020-01-01&to=2020-01-31"):
        p = c.get("/api/export.pdf" + query)
        assert p.status_code == 200 and p.content.startswith(b"%PDF") and p.content.rstrip().endswith(b"%%EOF")
    assert c.get("/api/export.csv?from=2026-12-31&to=2026-12-01").status_code == 422

    d, _ = new_user()
    old = "ID,Title,Amount,Category,Type,Date\n1,Salary,50000,Salary,income,2026-10-01\n2,Bus,40,Transport,expense,2026-10-02\n"
    assert d.post("/api/import", json={"csv": old}).json() == {"added": 2, "skipped": 0}
    assert d.post("/api/import", json={"csv": old}).json() == {"added": 0, "skipped": 2}
    assert d.get("/api/transactions?category=Travel").json()["total"] == 1
    bad = old + "3,Oops,abc,Food,expense,2026-10-03\n"
    e, _ = new_user()
    assert e.post("/api/import", json={"csv": bad}).status_code == 422
    assert e.get("/api/transactions").json()["total"] == 0               # all or nothing
    assert e.post("/api/import", json={"csv": r.content.decode("utf-8")}).json()["added"] == 2


def test_rupee_formatting():
    assert reports.rupees(123456789) == "₹12,34,567.89"
    assert reports.rupees(-5) == "-₹0.05"
    assert reports.rupees(100000) == "₹1,000.00"
