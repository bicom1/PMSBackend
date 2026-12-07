from pathlib import Path

p = Path(__file__).resolve().parents[1] / 'src' / 'services' / 'patientService.js'
text = p.read_text(encoding='utf-8')
if "import { isDentalDepartment, normalizeDepartmentCode" not in text:
    text = text.replace(
        "import { AUDIT, BOOKING_STATUS, DEPARTMENT_CODES, GENDERS, ROLES } from '../constants/index.js';",
        "import { AUDIT, BOOKING_STATUS, DEPARTMENT_CODES, GENDERS, ROLES } from '../constants/index.js';\n"
        "import { isDentalDepartment, normalizeDepartmentCode } from '../utils/departments.js';",
    )

replacements = [
    (
        "export async function nextPatientCode(departmentCode, session) {\n  const prefix = DEPARTMENT_CODES[departmentCode]?.prefix;",
        "export async function nextPatientCode(departmentCode, session) {\n  const code = normalizeDepartmentCode(departmentCode);\n  const prefix = DEPARTMENT_CODES[code]?.prefix;",
    ),
    (
        "  const counter = await PatientIdCounter.findOneAndUpdate(\n    { departmentCode },",
        "  const counter = await PatientIdCounter.findOneAndUpdate(\n    { departmentCode: code },",
    ),
    ("departmentCode !== 'SURGERY'", "departmentCode !== 'DENTAL'"),
    ("departmentCode === 'SURGERY'", "departmentCode === 'DENTAL'"),
    ("const otherCode = patient.departmentCode === 'SKIN' ? 'SURGERY' : 'SKIN';",
     "const otherCode = patient.departmentCode === 'SKIN' ? 'DENTAL' : 'SKIN';"),
]

for old, new in replacements:
    if old not in text:
        print('MISSING', repr(old[:70]))
    else:
        text = text.replace(old, new)
        print('ok', old[:50])

p.write_text(text, encoding='utf-8')
print('done SURGERY left', text.count('SURGERY'))
