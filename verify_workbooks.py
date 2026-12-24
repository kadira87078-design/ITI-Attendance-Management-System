import os
import openpyxl

archive_dir = r"C:\Users\ADMIN\Documents\ITI-Attendance-Management-System-Git\attendance-sync\Student attendance"
files = sorted([f for f in os.listdir(archive_dir) if f.endswith('.xlsx')])
print(f"Total workbooks: {len(files)}")
print()
for f in files:
    full_path = os.path.join(archive_dir, f)
    wb = openpyxl.load_workbook(full_path)
    sheet = wb.active
    print(f"=== {f} ===")
    # Headers
    headers = [cell.value for cell in sheet[1]]
    print(f"  Headers: {headers}")
    # Data rows
    for row_idx in range(2, min(sheet.max_row + 1, 8)):
        row = [cell.value for cell in sheet[row_idx]]
        print(f"  Row {row_idx-1}: Date={row[0]}, InTime={row[1]}, OutTime={row[2]}")
    print()
PYEOF