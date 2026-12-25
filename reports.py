"""CSV and PDF generation from database rows."""
import csv
import io
import os
import re
from datetime import date, datetime, timezone
from xml.sax.saxutils import escape

from reportlab.graphics.charts.barcharts import VerticalBarChart
from reportlab.graphics.shapes import Drawing, Rect, String
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (CondPageBreak, Paragraph, SimpleDocTemplate, Spacer, Table,
                                TableStyle)

import finance

FONT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fonts")
# Bundled because the built-in PDF fonts have no rupee sign. ReportSans is DejaVu Sans with its
# ligature table removed, otherwise text shaping draws "st" as an old-style ligature.
pdfmetrics.registerFont(TTFont("DejaVu", os.path.join(FONT_DIR, "ReportSans.ttf")))
pdfmetrics.registerFont(TTFont("DejaVu-Bold", os.path.join(FONT_DIR, "ReportSans-Bold.ttf")))
pdfmetrics.registerFontFamily("DejaVu", normal="DejaVu", bold="DejaVu-Bold",
                              italic="DejaVu", boldItalic="DejaVu-Bold")
# DejaVu has no Devanagari; this font plus HarfBuzz shaping (uharfbuzz) renders Hindi and Marathi notes.
pdfmetrics.registerFont(TTFont("Deva", os.path.join(FONT_DIR, "NotoSansDevanagari-Regular.ttf")))
DEVANAGARI = re.compile("([\u0900-\u097f\u200c\u200d]+)")


def markup(value: str) -> str:
    """Escape user text for a Paragraph, switching fonts for Devanagari runs."""
    return DEVANAGARI.sub(r'<font name="Deva">\1</font>', escape(value))

INK = colors.HexColor("#0F172A")
MUTED = colors.HexColor("#475569")
LINE = colors.HexColor("#CBD5E1")
SHADE = colors.HexColor("#F1F5F9")
BLUE = colors.HexColor("#1D4ED8")
GREEN = colors.HexColor("#0F766E")
RED = colors.HexColor("#BE123C")

TYPE_LABEL = {"income": "Income", "expense": "Expense", "savings": "Savings deposit",
              "withdrawal": "Savings withdrawal"}


def rupees(paise: int) -> str:
    """Indian digit grouping: 12,34,567.89"""
    sign = "-" if paise < 0 else ""
    whole, frac = divmod(abs(paise), 100)
    s = str(whole)
    if len(s) > 3:
        head, tail = s[:-3], s[-3:]
        parts = []
        while len(head) > 2:
            parts.insert(0, head[-2:])
            head = head[:-2]
        s = ",".join([head, *parts, tail])
    return f"{sign}\u20b9{s}.{frac:02d}"


def _safe_cell(value: str) -> str:
    # Stops spreadsheet programs from running a note such as "=HYPERLINK(...)" as a formula.
    return "'" + value if value[:1] in ("=", "+", "-", "@", "\t", "\r") else value


def build_csv(rows) -> bytes:
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(["Transaction ID", "Date", "Type", "Category", "Description", "Amount", "Payment method"])
    for r in rows:
        w.writerow([r["id"], r["date"], TYPE_LABEL[r["type"]], _safe_cell(r["category"]),
                    _safe_cell(r["description"]), f"{r['amount'] / 100:.2f}", _safe_cell(r["method"])])
    return out.getvalue().encode("utf-8-sig")  # BOM so Excel reads non-English text correctly


def _d(day: str) -> str:
    return date.fromisoformat(day).strftime("%d %b %Y")


def _monthly_chart(rows):
    months = sorted({r["date"][:7] for r in rows})[-12:]
    per = [finance.totals([r for r in rows if r["date"][:7] == m]) for m in months]
    d = Drawing(174 * mm, 62 * mm)
    ch = VerticalBarChart()
    ch.x, ch.y, ch.width, ch.height = 20 * mm, 9 * mm, 150 * mm, 44 * mm
    ch.data = [[p[k] / 100 for p in per] for k in ("income", "expense", "deposits")]
    ch.categoryAxis.categoryNames = [date.fromisoformat(m + "-01").strftime("%b %y") for m in months]
    ch.categoryAxis.labels.fontName = ch.valueAxis.labels.fontName = "DejaVu"
    ch.categoryAxis.labels.fontSize = ch.valueAxis.labels.fontSize = 7
    ch.valueAxis.valueMin = 0
    ch.valueAxis.labelTextFormat = lambda v: f"{v:,.0f}"
    ch.barWidth = 3
    ch.groupSpacing = 6
    for i, col in enumerate((GREEN, RED, BLUE)):
        ch.bars[i].fillColor = col
        ch.bars[i].strokeColor = None
    d.add(ch)
    for i, (label, col) in enumerate((("Income", GREEN), ("Expenses", RED), ("Savings deposits", BLUE))):
        x = 20 * mm + i * 36 * mm
        d.add(Rect(x, 57 * mm, 3 * mm, 3 * mm, fillColor=col, strokeColor=None))
        d.add(String(x + 4.5 * mm, 57.3 * mm, label, fontName="DejaVu", fontSize=7.5, fillColor=MUTED))
    return d


def _share_bar(amount: int, largest: int):
    d = Drawing(56 * mm, 3.2 * mm)
    d.add(Rect(0, 0, 56 * mm, 2.6 * mm, fillColor=SHADE, strokeColor=None))
    d.add(Rect(0, 0, max(0.6 * mm, 56 * mm * amount / largest), 2.6 * mm, fillColor=BLUE, strokeColor=None))
    return d


def build_pdf(user, all_rows, start, end) -> bytes:
    """`all_rows` is the user's whole history, so opening and closing balances are correct."""
    rows = [r for r in all_rows if start <= r["date"] <= end]
    before = [r for r in all_rows if r["date"] < start]
    upto = [r for r in all_rows if r["date"] <= end]
    t = finance.totals(rows)
    opening, closing = finance.balances(user, before), finance.balances(user, upto)

    base = ParagraphStyle("b", fontName="DejaVu", fontSize=9, leading=12, textColor=INK, shaping=1)
    small = ParagraphStyle("s", parent=base, fontSize=8, leading=10)
    head = ParagraphStyle("h", parent=base, fontName="DejaVu-Bold", fontSize=12, leading=16,
                          spaceBefore=10, spaceAfter=5)
    brand = ParagraphStyle("br", parent=base, fontName="DejaVu-Bold", fontSize=20, leading=24, textColor=BLUE)

    def table(data, widths, num_cols=(), header=True, extra=()):
        tb = Table(data, colWidths=[w * mm for w in widths], repeatRows=1 if header else 0)
        style = [("FONT", (0, 0), (-1, -1), "DejaVu", 8.5), ("TEXTCOLOR", (0, 0), (-1, -1), INK),
                 ("LINEBELOW", (0, 0), (-1, -1), 0.4, LINE), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                 ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 4)]
        if header:
            style += [("FONT", (0, 0), (-1, 0), "DejaVu-Bold", 8), ("BACKGROUND", (0, 0), (-1, 0), SHADE)]
        for c in num_cols:
            style.append(("ALIGN", (c, 0), (c, -1), "RIGHT"))
        tb.setStyle(TableStyle(style + list(extra)))
        return tb

    rate = "—" if t["savings_rate"] is None else f"{t['savings_rate']}%"
    story = [
        Paragraph("FINVAULT", brand),
        Paragraph("Personal savings and expense report", ParagraphStyle("x", parent=base, textColor=MUTED)),
        Spacer(1, 6),
        Paragraph(f"<b>Account holder:</b> {markup(user['name'])}", base),
        Paragraph(f"<b>Reporting period:</b> {_d(start)} to {_d(end)}", base),
        Paragraph(f"<b>Generated:</b> {datetime.now(timezone.utc):%d %b %Y, %H:%M} UTC", base),
        Paragraph("Income, expense and savings summary", head),
        table([["Total income", rupees(t["income"])],
               ["Total expenses", rupees(t["expense"])],
               ["Net savings (income − expenses)", rupees(t["net_savings"])],
               ["Savings percentage (net savings ÷ income)", rate],
               ["Savings deposits", rupees(t["deposits"])],
               ["Savings withdrawals", rupees(t["withdrawals"])]], [110, 64], (1,), header=False),
        Paragraph("Balances", head),
        table([["", "Start of period", "End of period"],
               ["Available balance", rupees(opening["available"]), rupees(closing["available"])],
               ["Savings balance", rupees(opening["savings"]), rupees(closing["savings"])]],
              [74, 50, 50], (1, 2)),
        Paragraph(f"<b>Remaining available balance:</b> {rupees(closing['available'])}",
                  ParagraphStyle("rb", parent=base, spaceBefore=5)),
    ]
    if rows:
        story += [CondPageBreak(80 * mm), Paragraph("Monthly cash flow", head)]
        if len({r["date"][:7] for r in rows}) > 12:
            story.append(Paragraph("Chart shows the latest 12 months with entries.", small))
        story.append(_monthly_chart(rows))
    cats = finance.by_category(rows)
    if cats:
        total = sum(c["amount"] for c in cats)
        story += [CondPageBreak(50 * mm), Paragraph("Spending by category", head),
                  table([["Category", "", "Amount", "Share"]] +
                        [[Paragraph(markup(c["category"]), small), _share_bar(c["amount"], cats[0]["amount"]),
                          rupees(c["amount"]), f"{c['amount'] * 100 / total:.1f}%"] for c in cats],
                        [50, 60, 40, 24], (2, 3))]
    story += [CondPageBreak(40 * mm), Paragraph(f"Transactions ({len(rows)})", head)]
    if rows:
        data = [["Date", "Type", "Category", "Description", "Method", "Amount"]]
        for r in sorted(rows, key=lambda r: (r["date"], r["id"])):
            data.append([_d(r["date"]), Paragraph(TYPE_LABEL[r["type"]], small),
                         Paragraph(markup(r["category"]), small), Paragraph(markup(r["description"]), small),
                         Paragraph(markup(r["method"] or "—"), small), rupees(r["amount"])])
        story.append(table(data, [21, 22, 26, 51, 22, 32], (5,)))
    else:
        story.append(Paragraph("No transactions were recorded in this period.", base))

    def footer(canvas, doc):
        canvas.setFont("DejaVu", 7.5)
        canvas.setFillColor(MUTED)
        canvas.drawString(18 * mm, 10 * mm, "FinVault")
        canvas.drawRightString(A4[0] - 18 * mm, 10 * mm, f"Page {doc.page}")

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm,
                            topMargin=16 * mm, bottomMargin=18 * mm,
                            title=f"FinVault report {start} to {end}", author="FinVault")
    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return buf.getvalue()
