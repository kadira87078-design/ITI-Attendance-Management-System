import firebase_admin
from firebase_admin import credentials, firestore

sa = r'C:\secrets\iti-attendance-system-dd901-firebase-adminsdk-fbsvc-62856c69a9.json'
cred = credentials.Certificate(sa)
app = firebase_admin.initialize_app(cred)
db = firestore.client()

# List all collections
collections = list(db.collections())
print("Collections:")
for c in collections:
    print(f"  {c.id}")

# Check Students collection count
students = list(db.collection('Students').get())
print(f"\nStudents: {len(students)}")

# Check attendance_records collection count
attendance = list(db.collection('attendance_records').get())
print(f"Attendance records: {len(attendance)}")

# Check a few attendance records with structure
print("\nSample attendance records:")
for doc in attendance[:3]:
    data = doc.to_dict()
    print(f"  docID: {doc.id}")
    print(f"  keys: {list(data.keys())[:15]}")
    for k in ['machineUserId', 'studentId', 'studentUid', 'date', 'inTime', 'outTime', 'status']:
        if k in data:
            print(f"    {k}: {data[k]}")
    print()