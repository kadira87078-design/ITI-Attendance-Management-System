import firebase_admin
from firebase_admin import credentials, firestore

SERVICE_ACCOUNT_PATH = r"C:\secrets\iti-attendance-system-dd901-firebase-adminsdk-fbsvc-62856c69a9.json"
cred = credentials.Certificate(SERVICE_ACCOUNT_PATH)
default_app = firebase_admin.initialize_app(cred)
db = firestore.client()

# Test fetching a student and their attendance
uid = "DmnC7wM2kvgBHZgd8bSbpSKx1Gh1"  # Abdul Kadir - uid 1

# Fetch student
student_ref = db.collection("Students").document(uid)
student_doc = student_ref.get()
student_data = student_doc.to_dict()
print(f"Student: uid={student_doc.id}, name={student_data.get('name')}, studentUniqueId={student_data.get('studentUniqueId')}")

# Fetch attendance records
print(f"\nFetching attendance_records where studentId == '{uid}'")
snap = db.collection("attendance_records").where("studentId", "==", uid).get()
print(f"Number of docs: {len(snap)}")

records = []
for doc in snap:
    data = doc.to_dict()
    print(f"  Record: date={data.get('date')}, inTime={data.get('inTime')}, outTime={data.get('outTime')}, status={data.get('status')}")
    records.append({
        "date": data.get("date") or "",
        "inTime": data.get("inTime"),
        "outTime": data.get("outTime"),
        "status": data.get("status", "PRESENT"),
    })

print(f"\nRecords parsed: {len(records)}")

# Now test the build_workbook_rows function from the archive module
sys_path = __import__('sys').path
sys.path.insert(0, __import__('os').path.join(__import__('os').path.dirname(__file__), 'attendance-sync'))
from student_attendance_archive import build_date_rows, _time_value, parse_date

rows = build_date_rows(records)
print(f"\nbuild_date_rows result: {rows}")
print(f"Number of date rows: {len(rows)}")
PYEOF