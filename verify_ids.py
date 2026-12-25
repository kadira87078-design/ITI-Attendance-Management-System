import firebase_admin
from firebase_admin import credentials, firestore

sa = r'C:\secrets\iti-attendance-system-dd901-firebase-adminsdk-fbsvc-62856c69a9.json'
cred = credentials.Certificate(sa)
app = firebase_admin.initialize_app(cred)
db = firestore.client()

coll = db.collection('student_unique_ids').stream()
print('Student Unique IDs:')
for d in coll:
    data = d.to_dict()
    status = data.get('status', 'UNKNOWN')
    uid = data.get('uid', '')[:12]
    student_doc_id = data.get('studentDocId', '')[:12]
    print(f"  ID={status}, uid={uid}..., studentDocId={student_doc_id}")