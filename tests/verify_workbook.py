"""
Integrity verification tests for the migrated workbook (حساباتي_المنصة_الذكية.xlsx)
and (once fetched back from Drive) the converted Google Sheet.
"""
import sys
from pathlib import Path
import openpyxl

XLSX_PATH = Path(r"d:\AMR\mymoney\حساباتي_المنصة_الذكية.xlsx")


def verify_workbook(path: Path) -> None:
    wb = openpyxl.load_workbook(path, data_only=False)
    expected_tabs = [
        "لوحة التحكم",
        "المعاملات",
        "حسابات الأشخاص",
        "ملخص الأشخاص",
        "الأرصدة والعملات",
        "التصنيفات والقواعد",
        "سجل الأسعار",
        "أرشيف الأجنبي",
    ]
    assert wb.sheetnames == expected_tabs, f"Unexpected sheets: {wb.sheetnames}"

    for sname in expected_tabs:
        ws = wb[sname]
        assert ws.views.sheetView[0].rightToLeft is True, f"{sname} is not RTL"

    ws_tx = wb["المعاملات"]
    tx_count = 0
    for r in range(2, ws_tx.max_row + 1):
        tx_id = ws_tx.cell(r, 1).value
        amt = ws_tx.cell(r, 6).value
        if tx_id is None and amt is None:
            continue
        tx_count += 1
        assert isinstance(amt, (int, float)) and amt > 0, f"Row {r} invalid amount: {amt}"
        cat = ws_tx.cell(r, 5).value
        assert cat and cat != "غير مصنف", f"Row {r} unclassified: {cat}"
    assert tx_count >= 496, f"Expected >=496 transactions, got {tx_count}"

    # Verify active الحاج balance nets to 0.00 and أحمد balance nets to -26,500.00
    ws_ppl = wb["حسابات الأشخاص"]
    hajj_net = 0.0
    ahmed_net = 0.0
    for r in range(2, ws_ppl.max_row + 1):
        person = ws_ppl.cell(r, 3).value
        cycle = ws_ppl.cell(r, 10).value
        if cycle == "نشط":
            amt = float(ws_ppl.cell(r, 5).value or 0)
            dir_s = str(ws_ppl.cell(r, 4).value or "")
            eff = amt if dir_s.startswith("لي") else -amt
            if person == "الحاج":
                hajj_net += eff
            elif person == "أحمد":
                ahmed_net += eff
    assert abs(hajj_net) < 0.01, f"Active الحاج balance should be 0.00, got {hajj_net}"
    assert abs(ahmed_net + 26500.0) < 0.01, f"Active أحمد balance should be -26500.00, got {ahmed_net}"

    print(f"Workbook verification PASSED ({path.name}): {tx_count} transactions, active الحاج net = {hajj_net:.2f} EGP, active أحمد net = {ahmed_net:.2f} EGP")


if __name__ == "__main__":
    p = Path(sys.argv[1]) if len(sys.argv) > 1 else XLSX_PATH
    verify_workbook(p)
