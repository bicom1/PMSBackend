from pathlib import Path

p = Path(__file__).resolve().parents[1] / 'src' / 'validators' / 'schemas.js'
text = p.read_text(encoding='utf-8')
text = text.replace("z.enum(['SKIN', 'SURGERY'])", "z.enum(['SKIN', 'DENTAL', 'SURGERY'])")
text = text.replace(
    "z.enum(['ADMIN', 'CLINIC_MANAGER', 'DOCTOR'])",
    "z.enum(['ADMIN', 'CLINIC_MANAGER', 'DOCTOR', 'RECEPTIONIST'])",
)
p.write_text(text, encoding='utf-8')
print('patched', p)
