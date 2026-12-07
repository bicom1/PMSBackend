from pathlib import Path

p = Path(__file__).resolve().parents[1] / 'src' / 'services' / 'submissionService.js'
text = p.read_text(encoding='utf-8')

replacements = [
    ("for (const select of SURGERY_SELECTS) {", "for (const select of DENTAL_SELECTS) {"),
    ("stored.fields = await mapCustomFields('SURGERY', details.fields || [], session);",
     "stored.fields = await mapCustomFields('DENTAL', details.fields || [], session);"),
    ("const isSurgery = String(submission.departmentCode || '').toUpperCase() === 'SURGERY';",
     "const isSurgery = isDentalDepartment(submission.departmentCode);"),
    ("canEditSurgeryDetails: isStaff && isSurgery,",
     "canEditSurgeryDetails: isStaff && isSurgery,\n    canEditDentalDetails: isStaff && isSurgery,"),
    ("const otherCode = patient.departmentCode === 'SKIN' ? 'SURGERY' : 'SKIN';",
     "const otherCode = patient.departmentCode === 'SKIN' ? 'DENTAL' : 'SKIN';"),
    ("submission.departmentCode === 'SURGERY' ? SurgerySubmissionDetail.findOne({ submission: submission._id }).lean() : null,",
     "isDentalDepartment(submission.departmentCode) ? SurgerySubmissionDetail.findOne({ submission: submission._id }).lean() : null,"),
    ("if (code === 'SURGERY') return 'Surgery';",
     "if (code === 'DENTAL' || code === 'SURGERY') return 'Dental';"),
    ("throw new ApiError(403, 'You do not have permission to update surgery details');",
     "throw new ApiError(403, 'You do not have permission to update dental details');"),
    ("if (submission.departmentCode !== 'SURGERY') {\n    throw new ApiError(400, 'Surgery details are only available on surgery forms');\n  }",
     "if (!isDentalDepartment(submission.departmentCode)) {\n    throw new ApiError(400, 'Dental details are only available on dental forms');\n  }"),
]

for old, new in replacements:
    if old not in text:
        print('MISSING:', old[:80])
    else:
        text = text.replace(old, new, 1)
        print('ok:', old[:60])

p.write_text(text, encoding='utf-8')
print('done')
