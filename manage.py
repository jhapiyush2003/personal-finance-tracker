"""Admin helper.  Usage: python manage.py reset-password you@example.com"""
import getpass
import sys

import db
import finance_tracker as app

if len(sys.argv) != 3 or sys.argv[1] != "reset-password":
    sys.exit(__doc__)
email = sys.argv[2].strip().lower()
password = getpass.getpass("New password: ")
try:
    app.require_strong(password)
except app.HTTPException as e:
    sys.exit(e.detail)
with db.connect() as c:
    user = c.one("SELECT id FROM fv_users WHERE email = ?", (email,))
    if not user:
        sys.exit("No account with that email.")
    c.execute("UPDATE fv_users SET password_hash = ? WHERE id = ?", (app.hash_password(password), user["id"]))
    c.execute("DELETE FROM fv_sessions WHERE user_id = ?", (user["id"],))
print("Password changed.")
