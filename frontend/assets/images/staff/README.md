# Demo staff portraits

These are **demo-only profile images** for the seven canonical seeded staff
accounts (Admin, three Doctors and three Nurses). They are not photographs of
real staff at this deployment and must not be presented as real clinician
identities.

- `admin-1.jpg`, `doctor-1.jpg`, `nurse-1.jpg`: synthetic faces from
  [This Person Does Not Exist](https://thispersondoesnotexist.com/)
  (StyleGAN2, Karras et al.), downloaded 2026-11-11, cropped/resized to
  128×128 JPEG and stripped of metadata.
- `doctor-2.jpg`, `doctor-3.jpg`, `nurse-2.jpg`, `nurse-3.jpg`: demo
  placeholder portraits from [randomuser.me](https://randomuser.me/)
  (`women/52.jpg`, `men/46.jpg`, `women/65.jpg`, `women/33.jpg`), downloaded
  2026-12-25, already 128×128 JPEG. These are the same category of local
  placeholder portraits documented in `../doctors/README.md` (UI Faces
  collection), not identity-verified staff photos. The built-in workspace
  image generator was unavailable (insufficient balance) when these four were
  added.
- Neither source publishes separate per-image licensing terms. These files are
  demo placeholders; replace them with approved, licensed staff photos (or a
  proper identity provider) before any real deployment.
- Do not use these images for identity verification, biometric matching, or to
  imply that a synthetic account belongs to a real person.
