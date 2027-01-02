# Changelog

All notable changes to SNFX Online are documented here.
This project follows [Semantic Versioning](https://semver.org/) and [Conventional Commits](https://www.conventionalcommits.org/).

## [5.153.0](https://github.com/snfx-johaver/Athena/compare/v5.152.3...v5.153.0) (2027-01-02)


### Added

* **audit:** attribute email-era audit entries to the linked account at read time ([#1060](https://github.com/snfx-johaver/Athena/issues/1060)) ([8ff0bcc](https://github.com/snfx-johaver/Athena/commit/8ff0bcc480b591e81d695989575629bc35f47cf5))
* **todo:** concise To Do answers (counts, top 5, show all, named list) ([#1058](https://github.com/snfx-johaver/Athena/issues/1058)) [skip release] ([e1962c0](https://github.com/snfx-johaver/Athena/commit/e1962c0bbd108795d6690a52c0a553f4d0b6c11f))


### Fixed

* **language:** memory contents never change the reply language ([#1059](https://github.com/snfx-johaver/Athena/issues/1059)) [skip release] ([1134473](https://github.com/snfx-johaver/Athena/commit/11344736ef215b01e7e2ac95895be9d3f35f9636))

## [5.152.3](https://github.com/snfx-johaver/Athena/compare/v5.152.2...v5.152.3) (2027-01-02)


### Fixed

* **memory:** recall note lists entries when date words do not match ([#1057](https://github.com/snfx-johaver/Athena/issues/1057)) ([f7ddd87](https://github.com/snfx-johaver/Athena/commit/f7ddd877d0211b4794b862106d10598891400403))

## [5.152.2](https://github.com/snfx-johaver/Athena/compare/v5.152.1...v5.152.2) (2027-01-02)


### Fixed

* **auth:** linked Microsoft sign-in acts as its Athena account ([#1055](https://github.com/snfx-johaver/Athena/issues/1055)) [skip release] ([0a48714](https://github.com/snfx-johaver/Athena/commit/0a48714206eafe1699ad2f3c72cfcbcfcf115daa))
* **memory:** empty recall hands over to Frost memory_search; no profile notice for question status ([#1056](https://github.com/snfx-johaver/Athena/issues/1056)) ([40a46fe](https://github.com/snfx-johaver/Athena/commit/40a46fe038918626beeaa9b60d39c88eef7152bf))

## [5.152.1](https://github.com/snfx-johaver/Athena/compare/v5.152.0...v5.152.1) (2027-01-02)


### Fixed

* **keeper:** admit Microsoft-signed-in owners to turn proposals and pin memory-save reply language ([#1054](https://github.com/snfx-johaver/Athena/issues/1054)) ([02be56f](https://github.com/snfx-johaver/Athena/commit/02be56f5928115a71565ff4721c5ab6a67f393c1))

## [5.152.0](https://github.com/snfx-johaver/Athena/compare/v5.151.5...v5.152.0) (2027-01-01)


### Added

* **frost:** save 'remember' to native memory and recall it before Keeper ([#1052](https://github.com/snfx-johaver/Athena/issues/1052)) ([b664b3a](https://github.com/snfx-johaver/Athena/commit/b664b3adb4e89dcdcf2b82ec24d9458103cc410d))

## [5.151.5](https://github.com/snfx-johaver/Athena/compare/v5.151.4...v5.151.5) (2027-01-01)


### Fixed

* **frost:** scope area temperature to sensors assigned to the area ([#1053](https://github.com/snfx-johaver/Athena/issues/1053)) ([27d24cd](https://github.com/snfx-johaver/Athena/commit/27d24cd76f6e60c722ccc2f4b41e1cd67cab5e7c))

## [5.151.4](https://github.com/snfx-johaver/Athena/compare/v5.151.3...v5.151.4) (2027-01-01)


### Fixed

* **frost:** only list all-day events that cover today ([#1051](https://github.com/snfx-johaver/Athena/issues/1051)) ([7b1f84c](https://github.com/snfx-johaver/Athena/commit/7b1f84c53da9b11905f7dfdd39e134a0d521b2b5))
* **keeper:** require an explicit Knowledge sync agent and report real errors [skip release] ([#1050](https://github.com/snfx-johaver/Athena/issues/1050)) ([5a1b0de](https://github.com/snfx-johaver/Athena/commit/5a1b0de6ed71ae45c476e04dbbd0ce265a6df392))

## [5.151.3](https://github.com/snfx-johaver/Athena/compare/v5.151.2...v5.151.3) (2027-01-01)


### Fixed

* **frost:** answer area temperature from temperature sensors ([#1049](https://github.com/snfx-johaver/Athena/issues/1049)) ([e1c2dac](https://github.com/snfx-johaver/Athena/commit/e1c2dacb79be129dcafccf27a6ed518133982b35))
* **frost:** name browser session-policy and question-profile errors ([#1048](https://github.com/snfx-johaver/Athena/issues/1048)) [skip release] ([0f9b754](https://github.com/snfx-johaver/Athena/commit/0f9b7540d90fab35477d7d3662c88d6c94e44cad)), closes [#1046](https://github.com/snfx-johaver/Athena/issues/1046)

## [5.151.2](https://github.com/snfx-johaver/Athena/compare/v5.151.1...v5.151.2) (2027-01-01)


### Fixed

* fixed reads accept routed NL/EN wordings and large light domains ([#1047](https://github.com/snfx-johaver/Athena/issues/1047)) ([51046db](https://github.com/snfx-johaver/Athena/commit/51046db76d6622200c8905fa28839627e3e7328e))


### Documentation

* record verified live state and 01-01 rulings ([#1045](https://github.com/snfx-johaver/Athena/issues/1045)) [skip release] ([bd81100](https://github.com/snfx-johaver/Athena/commit/bd8110054a9abe3c9fe289e214eb787d5cd8fc1c))

## [5.151.1](https://github.com/snfx-johaver/Athena/compare/v5.151.0...v5.151.1) (2026-12-31)


### Documentation

* record decision 22 change windows ([#1043](https://github.com/snfx-johaver/Athena/issues/1043)) ([c90c0b0](https://github.com/snfx-johaver/Athena/commit/c90c0b049d1de8e108edfe388901e6a93f2d9fd4))

## [5.151.0](https://github.com/snfx-johaver/Athena/compare/v5.150.2...v5.151.0) (2026-12-31)


### Added

* **calendar:** streamline attendee-free event creation ([ccf59a8](https://github.com/snfx-johaver/Athena/commit/ccf59a86a19868f45815fb29cfb9781270b36d58))
* **calendar:** streamline attendee-free events ([6ee938a](https://github.com/snfx-johaver/Athena/commit/6ee938aa6ff07c90cc818e60534a35512e0ae62c))


### Fixed

* **calendar:** bound conflict check before creation ([ce9e345](https://github.com/snfx-johaver/Athena/commit/ce9e345d5fde4646b53c5af0e281b5dcb55be11c))
* **calendar:** protect one-step event changes ([a0887cc](https://github.com/snfx-johaver/Athena/commit/a0887cc92db57deaff5b8611bf3fa3b4b9a20ec5))
* **keeper:** prepare read-only role [skip release] ([c226ed8](https://github.com/snfx-johaver/Athena/commit/c226ed866e7726d73371e05a943acb564d71fe9b))
* **keeper:** prepare read-only role for wave three ([465a568](https://github.com/snfx-johaver/Athena/commit/465a56894b080dc98e45db4057509079f369c234))
* **openclaw:** make workspace reconciliation idempotent ([b4fc490](https://github.com/snfx-johaver/Athena/commit/b4fc490a1310989d0e66a6296166d9100437f0a6))
* **openclaw:** reconcile Frost workspace [skip release] ([adb8fec](https://github.com/snfx-johaver/Athena/commit/adb8fecdffab59b56e6b8bb471ae79a64d441398))


### Documentation

* **openclaw:** coordinate workspace migration with W2 patch ([6b15cdd](https://github.com/snfx-johaver/Athena/commit/6b15cdd772b6a79f7192ad488a8b78bbd28d10f0))
* **openclaw:** restart gateway before workspace patch ([663a192](https://github.com/snfx-johaver/Athena/commit/663a192717d923c7708d453395cf52ff6ba15c9f))
* record calendar confirmation and session hygiene ([6a86a17](https://github.com/snfx-johaver/Athena/commit/6a86a1732f4bf2168fe407aee934542ed58bc755))
* record calendar confirmation and session hygiene [skip release] ([6c901ec](https://github.com/snfx-johaver/Athena/commit/6c901ec69c4e29a01ef2abfef8b08b4f0d94597e))

## [5.150.2](https://github.com/snfx-johaver/Athena/compare/v5.150.1...v5.150.2) (2026-12-31)


### Documentation

* clarify approval decision record ([605628e](https://github.com/snfx-johaver/Athena/commit/605628e0aadeefa1df07b35212786e5434edde30))
* record MCP and approval decisions ([100adb3](https://github.com/snfx-johaver/Athena/commit/100adb3e125dd7c0aed8034f44c848e1b0af39bb))

## [5.150.1](https://github.com/snfx-johaver/Athena/compare/v5.150.0...v5.150.1) (2026-12-31)


### Documentation

* **keeper:** define read-only role policy ([#1037](https://github.com/snfx-johaver/Athena/issues/1037)) ([ff068ea](https://github.com/snfx-johaver/Athena/commit/ff068ea6b33f4a936c77fb640b7cff2f770c4aa1))

## [5.150.0](https://github.com/snfx-johaver/Athena/compare/v5.149.11...v5.150.0) (2026-12-31)


### Added

* **openclaw:** add copy-only native workspace reconciliation ([#1036](https://github.com/snfx-johaver/Athena/issues/1036)) ([3c3dfbc](https://github.com/snfx-johaver/Athena/commit/3c3dfbc8bc5b365dcbea6c8a9c3407a2604db147))

## [5.149.11](https://github.com/snfx-johaver/Athena/compare/v5.149.10...v5.149.11) (2026-12-31)


### Fixed

* restrict home reads to Assist-exposed entities ([#1034](https://github.com/snfx-johaver/Athena/issues/1034)) ([ea19c6b](https://github.com/snfx-johaver/Athena/commit/ea19c6b8519dd6a528b2666cfeddcabdc618c877))

## [5.149.10](https://github.com/snfx-johaver/Athena/compare/v5.149.9...v5.149.10) (2026-12-31)


### Fixed

* **atlas:** deny outbound messaging authority ([#1035](https://github.com/snfx-johaver/Athena/issues/1035)) ([25bb660](https://github.com/snfx-johaver/Athena/commit/25bb66001f9fa891acde3d9c1f38bb51ffaf5d97))

## [5.149.9](https://github.com/snfx-johaver/Athena/compare/v5.149.8...v5.149.9) (2026-12-31)


### Fixed

* bind Talk evidence and honor configured STT model ([#1027](https://github.com/snfx-johaver/Athena/issues/1027)) ([dd37dc2](https://github.com/snfx-johaver/Athena/commit/dd37dc221d99f015d627b2d13c8e03a724968dcf))

## [5.149.8](https://github.com/snfx-johaver/Athena/compare/v5.149.7...v5.149.8) (2026-12-31)

## [5.149.7](https://github.com/snfx-johaver/Athena/compare/v5.149.6...v5.149.7) (2026-12-31)


### Fixed

* **presentation:** honor widget request cancellation ([#1029](https://github.com/snfx-johaver/Athena/issues/1029)) ([4ee85f3](https://github.com/snfx-johaver/Athena/commit/4ee85f36ae9187df27e263156eae869f78a7b5f8))

## [5.149.6](https://github.com/snfx-johaver/Athena/compare/v5.149.5...v5.149.6) (2026-12-31)


### Fixed

* **frost:** refresh native browser state after controls ([#1026](https://github.com/snfx-johaver/Athena/issues/1026)) ([deb7a04](https://github.com/snfx-johaver/Athena/commit/deb7a04f9c16cf588fbc8a7b7de0eedb0560d9fa))

## [5.149.5](https://github.com/snfx-johaver/Athena/compare/v5.149.4...v5.149.5) (2026-12-31)


### Fixed

* respect Graph throttling on To Do reads ([#1030](https://github.com/snfx-johaver/Athena/issues/1030)) ([aee57b8](https://github.com/snfx-johaver/Athena/commit/aee57b8f340fba41aff3ea7d29723811213f803f))

## [5.149.4](https://github.com/snfx-johaver/Athena/compare/v5.149.3...v5.149.4) (2026-12-31)


### Fixed

* **agent:** report stock gateway discovery as unsupported ([cdffe40](https://github.com/snfx-johaver/Athena/commit/cdffe404f6597123baad32a9ac7b0168137ac1be))
* **openclaw:** report offline-only MCP probe instead of a failed server ([f28afba](https://github.com/snfx-johaver/Athena/commit/f28afba91449adb376512aee887855263850198c))

## [5.149.3](https://github.com/snfx-johaver/Athena/compare/v5.149.2...v5.149.3) (2026-12-31)


### Fixed

* **openclaw:** preserve haassist in generated native config ([98d5b8a](https://github.com/snfx-johaver/Athena/commit/98d5b8a44488e000c1977573b5416f1c85b22236))

## [5.149.2](https://github.com/snfx-johaver/Athena/compare/v5.149.1...v5.149.2) (2026-12-31)


### Fixed

* include all room entities in home reads ([518da72](https://github.com/snfx-johaver/Athena/commit/518da727c0daa978be1259492605700fcaa62675))
* support general Home Assistant state reads ([367ca89](https://github.com/snfx-johaver/Athena/commit/367ca89b17865f14835cdeaa19fde0770901f79e))
* update ws to patched release ([d182989](https://github.com/snfx-johaver/Athena/commit/d1829892a6c657cc93052b36dd9c0cca52caacbe))

## [5.149.1](https://github.com/snfx-johaver/Athena/compare/v5.149.0...v5.149.1) (2026-12-30)


### Fixed

* **calendar:** enable reviewed ordinary events without chat ([#1024](https://github.com/snfx-johaver/Athena/issues/1024)) ([655095f](https://github.com/snfx-johaver/Athena/commit/655095fcc24b0957fd6875ff458824e226a4ab57))

## [5.149.0](https://github.com/snfx-johaver/Athena/compare/v5.148.9...v5.149.0) (2026-12-29)


### Added

* **admin:** add reviewed session archive editor ([8cc6383](https://github.com/snfx-johaver/Athena/commit/8cc638303f5ff4a9350d588301e9d448cbe56503))


### Fixed

* **admin:** save archive setting through the existing batch repository contract ([89ba28d](https://github.com/snfx-johaver/Athena/commit/89ba28db0de117a7a44104bcf0b00d8d9aa3ba77))
* **admin:** serialize session archive applies ([b0e01af](https://github.com/snfx-johaver/Athena/commit/b0e01af6250afef0e4d6bc0d4057633abba341bd))

## [5.148.9](https://github.com/snfx-johaver/Athena/compare/v5.148.8...v5.148.9) (2026-12-29)


### Fixed

* **auth:** allow all active accounts into Admin ([#1023](https://github.com/snfx-johaver/Athena/issues/1023)) ([300649f](https://github.com/snfx-johaver/Athena/commit/300649fef70f78f2122563bf64174e0de9f848fe))

## [5.148.8](https://github.com/snfx-johaver/Athena/compare/v5.148.7...v5.148.8) (2026-12-29)


### Fixed

* **auth:** allow all active accounts to approve owner actions ([#1022](https://github.com/snfx-johaver/Athena/issues/1022)) ([f6ebed5](https://github.com/snfx-johaver/Athena/commit/f6ebed5f2cdcc4038e4b8185aa5cd2291c4c9d4a))

## [5.148.7](https://github.com/snfx-johaver/Athena/compare/v5.148.6...v5.148.7) (2026-12-29)


### Documentation

* align Frost architecture with owner decisions ([30c95fa](https://github.com/snfx-johaver/Athena/commit/30c95fa22aa046d2942377ad2996dfd2f765d736))

## [5.148.6](https://github.com/snfx-johaver/Athena/compare/v5.148.5...v5.148.6) (2026-12-29)


### Fixed

* guard shared widget presentation requests ([6343ce0](https://github.com/snfx-johaver/Athena/commit/6343ce0d531bb7a8e0406e9ea61b3cb4e387921a))

## [5.148.5](https://github.com/snfx-johaver/Athena/compare/v5.148.4...v5.148.5) (2026-12-29)


### Fixed

* preserve Talk turns when audio diagnostics fail ([#1018](https://github.com/snfx-johaver/Athena/issues/1018)) ([86d61cb](https://github.com/snfx-johaver/Athena/commit/86d61cb9af3f0161ad13da199a64d3a3dbdc2175))

## [5.148.4](https://github.com/snfx-johaver/Athena/compare/v5.148.3...v5.148.4) (2026-12-29)


### Fixed

* prevent quoted text and names skewing language detection ([#1016](https://github.com/snfx-johaver/Athena/issues/1016)) ([121bddf](https://github.com/snfx-johaver/Athena/commit/121bddf3e0de850accd8830548ec4dc044c677f4))

## [5.148.3](https://github.com/snfx-johaver/Athena/compare/v5.148.2...v5.148.3) (2026-12-29)


### Fixed

* **frost:** accept Dutch and English calendar read variants ([#1017](https://github.com/snfx-johaver/Athena/issues/1017)) ([52d58e3](https://github.com/snfx-johaver/Athena/commit/52d58e3d742df14b261edb7dc8997fec8cc12b65))

## [5.148.2](https://github.com/snfx-johaver/Athena/compare/v5.148.1...v5.148.2) (2026-12-29)


### Fixed

* accept every active admin account for owner approval receipts ([#1019](https://github.com/snfx-johaver/Athena/issues/1019)) ([f85c35e](https://github.com/snfx-johaver/Athena/commit/f85c35e60eed1b45f12a395eabec904b9fe1ac4f))

## [5.148.1](https://github.com/snfx-johaver/Athena/compare/v5.148.0...v5.148.1) (2026-12-29)


### Documentation

* record owner decisions 11, 14, and 18 ([#1014](https://github.com/snfx-johaver/Athena/issues/1014)) ([c357f65](https://github.com/snfx-johaver/Athena/commit/c357f653f8f74fc19f5d322c7e88250353dcacae))

## [5.148.0](https://github.com/snfx-johaver/Athena/compare/v5.147.1...v5.148.0) (2026-12-28)


### Added

* **frost:** open enabled widgets through catalog ([4cd166b](https://github.com/snfx-johaver/Athena/commit/4cd166b0edbba71aeba56591bb68ae63d189e13d))


### Fixed

* **frost:** bind widget state to owned conversation ([89b1e9b](https://github.com/snfx-johaver/Athena/commit/89b1e9b6229366f944b229e86a21ce1cfccc9f7a))
* **frost:** defer widget binding initialization ([4855294](https://github.com/snfx-johaver/Athena/commit/485529427f9b97803aaf476425eaeb128ba6d353))
* **frost:** guard native widget presentation by turn ([6801fa6](https://github.com/snfx-johaver/Athena/commit/6801fa61504b638ad133b4b068f11c9083d65e40))
* **frost:** keep OpenClaw activity collapsed ([93de52e](https://github.com/snfx-johaver/Athena/commit/93de52ec4d3fdb3fee26f494d6736c9254e8d7b7))
* **frost:** present widgets on fixed read turns ([3b9b87c](https://github.com/snfx-johaver/Athena/commit/3b9b87c6f8ddbfd36587357504503c2962301b55))
* **frost:** speak validated final answer only ([955c7a1](https://github.com/snfx-johaver/Athena/commit/955c7a10bf4e18c930b99b4ed92b04547827c08e))
* **navigator:** expose authorized route planning ([a5b5315](https://github.com/snfx-johaver/Athena/commit/a5b53154b80189d2ee2f1f43444ad8e08e2169ec))
* **navigator:** guide direct route tool usage ([b6f1197](https://github.com/snfx-johaver/Athena/commit/b6f1197851a983379d777f9fb41030021721de67))
* **voice:** honor configured wake replies ([2805421](https://github.com/snfx-johaver/Athena/commit/28054215c0bb67c81ea6f5e4f1299d4aecc5d1e6))


### Documentation

* list widget intent module ([2dfab49](https://github.com/snfx-johaver/Athena/commit/2dfab492d05b6f47a26078306da8c924cec55da6))


### Maintenance

* **migrate:** remove legacy migration utilities ([#1013](https://github.com/snfx-johaver/Athena/issues/1013)) ([1a4e640](https://github.com/snfx-johaver/Athena/commit/1a4e640620e87de9cc168ff14f266b548b804660))

## [5.147.1](https://github.com/snfx-johaver/Athena/compare/v5.147.0...v5.147.1) (2026-12-28)


### Maintenance

* remove retired 4B model split ([#1009](https://github.com/snfx-johaver/Athena/issues/1009)) ([ac1ffdf](https://github.com/snfx-johaver/Athena/commit/ac1ffdfb0b71dc81f36862b540b328f4546e5db8))

## [5.147.0](https://github.com/snfx-johaver/Athena/compare/v5.146.8...v5.147.0) (2026-12-28)


### Added

* **frost:** enable skill workshop by default ([8b142de](https://github.com/snfx-johaver/Athena/commit/8b142dedf315db5e8b3a179d466e0e9283c16898))

## [5.146.8](https://github.com/snfx-johaver/Athena/compare/v5.146.7...v5.146.8) (2026-12-28)


### Fixed

* back off rate-limited widget polling ([efa96ed](https://github.com/snfx-johaver/Athena/commit/efa96edb56cf56e08abc2eec945a633fe6fae6b1))
* clarify calendar errors and resize widget ([c50dd37](https://github.com/snfx-johaver/Athena/commit/c50dd378ceb70bd317e1796aa7dbb392587a60d8))
* generate asset cache keys during image builds ([a0f9cc4](https://github.com/snfx-johaver/Athena/commit/a0f9cc48a088be986fe95beff3622d3641812a1c))
* preserve weather speech after status updates ([6177c12](https://github.com/snfx-johaver/Athena/commit/6177c12c351620f11dc9fb73852305a010910c33))
* render completed answers independently of speech playback ([8afda36](https://github.com/snfx-johaver/Athena/commit/8afda3693c64d8cbe7aa4e23ed9a428db94f9f0c))
* **voice:** honor wake briefing settings ([071ef23](https://github.com/snfx-johaver/Athena/commit/071ef230ab645a43071418a5bde980841952cf97))


### Maintenance

* integrate 5.146.7 release baseline ([e531757](https://github.com/snfx-johaver/Athena/commit/e5317575b9a36cc063a8fdb5a39535bcca5810f6))

## [5.146.7](https://github.com/snfx-johaver/Athena/compare/v5.146.6...v5.146.7) (2026-12-28)


### Fixed

* preserve complete fixed-read results ([#1005](https://github.com/snfx-johaver/Athena/issues/1005)) ([3ea0a8e](https://github.com/snfx-johaver/Athena/commit/3ea0a8e65b9c32ca5c5d3a37b7a29bf17d81c633))

## [5.146.6](https://github.com/snfx-johaver/Athena/compare/v5.146.5...v5.146.6) (2026-12-28)


### Fixed

* preserve fixed-read results in chat ([#1003](https://github.com/snfx-johaver/Athena/issues/1003)) ([98853dd](https://github.com/snfx-johaver/Athena/commit/98853dd21917e5543b5ebb46175c3d6054b4d789))

## [5.146.5](https://github.com/snfx-johaver/Athena/compare/v5.146.4...v5.146.5) (2026-12-28)

## [5.146.4](https://github.com/snfx-johaver/Athena/compare/v5.146.3...v5.146.4) (2026-12-28)


### Fixed

* **frost:** keep weather source visible at reply end ([#1001](https://github.com/snfx-johaver/Athena/issues/1001)) ([d6617cb](https://github.com/snfx-johaver/Athena/commit/d6617cb62e7f46eb56dc50ccb5c0149c41907108))

## [5.146.3](https://github.com/snfx-johaver/Athena/compare/v5.146.2...v5.146.3) (2026-12-27)


### Fixed

* close residual read-only reporting issues ([#1000](https://github.com/snfx-johaver/Athena/issues/1000)) ([60a57ef](https://github.com/snfx-johaver/Athena/commit/60a57ef0ee98246b6e6706bb9aa9deda97c1eb94))

## [5.146.2](https://github.com/snfx-johaver/Athena/compare/v5.146.1...v5.146.2) (2026-12-27)


### Fixed

* **ci:** reuse verified release regression evidence ([#998](https://github.com/snfx-johaver/Athena/issues/998)) ([73d46f0](https://github.com/snfx-johaver/Athena/commit/73d46f01852cb0dd49a4ff91169a1cab4d627286))
* settle fixed read acceptance failures ([#999](https://github.com/snfx-johaver/Athena/issues/999)) ([33d216e](https://github.com/snfx-johaver/Athena/commit/33d216e5172652a5f133245a9f06eaf18706d3f5))

## [5.146.1](https://github.com/snfx-johaver/Athena/compare/v5.146.0...v5.146.1) (2026-12-27)


### Fixed

* restore fixed read routing ([d81e1f4](https://github.com/snfx-johaver/Athena/commit/d81e1f4a9212ae9217f23bc8336118deba589b7a))

## [5.146.0](https://github.com/snfx-johaver/Athena/compare/v5.145.7...v5.146.0) (2026-12-27)


### Added

* add restricted owner Calendar widget receipts ([#982](https://github.com/snfx-johaver/Athena/issues/982)) ([0557c3a](https://github.com/snfx-johaver/Athena/commit/0557c3a40a31e4286f90d944eafb649e63717e27))

## [5.145.7](https://github.com/snfx-johaver/Athena/compare/v5.145.6...v5.145.7) (2026-12-27)


### Fixed

* settle fixed mail and todo reads ([#996](https://github.com/snfx-johaver/Athena/issues/996)) ([ed7cf4a](https://github.com/snfx-johaver/Athena/commit/ed7cf4aaef6ea900598fc2d3cb618b1d5336b6fb))

## [5.145.6](https://github.com/snfx-johaver/Athena/compare/v5.145.5...v5.145.6) (2026-12-27)


### Fixed

* recover Frost tool results and bound search ([#995](https://github.com/snfx-johaver/Athena/issues/995)) ([1305658](https://github.com/snfx-johaver/Athena/commit/13056586d93deb367018c6683f378abaf68cfaf5))

## [5.145.5](https://github.com/snfx-johaver/Athena/compare/v5.145.4...v5.145.5) (2026-12-27)


### Fixed

* isolate Frost read turns from write tools ([#992](https://github.com/snfx-johaver/Athena/issues/992)) ([b6b0e67](https://github.com/snfx-johaver/Athena/commit/b6b0e67a8f84aab887214dbf4f506c9168b65946))

## [5.145.4](https://github.com/snfx-johaver/Athena/compare/v5.145.3...v5.145.4) (2026-12-27)


### Documentation

* restore measurement traps reference ([#993](https://github.com/snfx-johaver/Athena/issues/993)) ([8ccd107](https://github.com/snfx-johaver/Athena/commit/8ccd107c4caa1245a600e4d828660afd4497094a))

## [5.145.3](https://github.com/snfx-johaver/Athena/compare/v5.145.2...v5.145.3) (2026-12-27)


### Documentation

* **agents:** owner decisions 27-12-2026, lean mode. ([46b87a6](https://github.com/snfx-johaver/Athena/commit/46b87a651501a66d6ecdf1d58ce3f26e3da61430))

## [5.145.2](https://github.com/snfx-johaver/Athena/compare/v5.145.1...v5.145.2) (2026-12-27)


### Fixed

* recover native Chat and Talk turns ([#990](https://github.com/snfx-johaver/Athena/issues/990)) ([c741cf7](https://github.com/snfx-johaver/Athena/commit/c741cf7dfc2a15343ed229b4d6a5a0f32458d451))

## [5.145.1](https://github.com/snfx-johaver/Athena/compare/v5.145.0...v5.145.1) (2026-12-26)


### Fixed

* route household reads safely before Frost ([#991](https://github.com/snfx-johaver/Athena/issues/991)) ([c599ade](https://github.com/snfx-johaver/Athena/commit/c599ade9ea7fd282fb4029188a64e3d8002de763))

## [5.145.0](https://github.com/snfx-johaver/Athena/compare/v5.144.0...v5.145.0) (2026-12-26)


### Added

* add privacy-safe turn timing report [skip release] ([1bc47dc](https://github.com/snfx-johaver/Athena/commit/1bc47dc433d6d5a00994ccf906764cf0cf44e519))

## [5.144.0](https://github.com/snfx-johaver/Athena/compare/v5.143.1...v5.144.0) (2026-12-26)


### Added

* **chat:** keep response language consistent per turn ([#984](https://github.com/snfx-johaver/Athena/issues/984)) ([f3a526d](https://github.com/snfx-johaver/Athena/commit/f3a526d8c2d345182368f9ca7f055e1b6338fc84))

## [5.143.1](https://github.com/snfx-johaver/Athena/compare/v5.143.0...v5.143.1) (2026-12-26)


### Fixed

* **frost:** add generic turn handover and read fast paths ([#983](https://github.com/snfx-johaver/Athena/issues/983)) ([a4d7c57](https://github.com/snfx-johaver/Athena/commit/a4d7c5766d9f509594de36f24c764e633f58bdbf))
* **frost:** preserve cold read continuations ([#987](https://github.com/snfx-johaver/Athena/issues/987)) ([a2a2870](https://github.com/snfx-johaver/Athena/commit/a2a2870ad1257ccb4c91cbe2130efa8db52a5cd5))

## [5.143.0](https://github.com/snfx-johaver/Athena/compare/v5.142.4...v5.143.0) (2026-12-26)


### Added

* add approved create-only board publication ([#977](https://github.com/snfx-johaver/Athena/issues/977)) ([45164e5](https://github.com/snfx-johaver/Athena/commit/45164e5bff8f5e49ed265e800f2f5e889adb7890))


### Fixed

* restore ENVOY draft regression extraction ([#986](https://github.com/snfx-johaver/Athena/issues/986)) ([e3c0feb](https://github.com/snfx-johaver/Athena/commit/e3c0febe2ab11c9d3db9c6e93fd667c3c7a596ed))

## [5.142.4](https://github.com/snfx-johaver/Athena/compare/v5.142.3...v5.142.4) (2026-12-26)


### Fixed

* **frost:** canonicalize retired split task routes ([#978](https://github.com/snfx-johaver/Athena/issues/978)) ([eb6db43](https://github.com/snfx-johaver/Athena/commit/eb6db4322278550b23dd6b8dfa6658043571b9c2))

## [5.142.3](https://github.com/snfx-johaver/Athena/compare/v5.142.2...v5.142.3) (2026-12-26)


### Fixed

* **calendar:** read granted native calendars on chat cache misses ([#981](https://github.com/snfx-johaver/Athena/issues/981)) ([06e31d1](https://github.com/snfx-johaver/Athena/commit/06e31d14ecaf64a9b57e9cb97fb1e296ad1a3ea5))

## [5.142.2](https://github.com/snfx-johaver/Athena/compare/v5.142.1...v5.142.2) (2026-12-26)


### Fixed

* restore clock routing and local model admission ([#980](https://github.com/snfx-johaver/Athena/issues/980)) ([4ba439f](https://github.com/snfx-johaver/Athena/commit/4ba439f43c4422228e07edddf9e6f324e8bfe765))

## [5.142.1](https://github.com/snfx-johaver/Athena/compare/v5.142.0...v5.142.1) (2026-12-26)


### Fixed

* guard backup admission with current journal ([#979](https://github.com/snfx-johaver/Athena/issues/979)) ([7f8b662](https://github.com/snfx-johaver/Athena/commit/7f8b662141da731d00d0a925ecf1fd64e5bc2d61))

## [5.142.0](https://github.com/snfx-johaver/Athena/compare/v5.141.4...v5.142.0) (2026-12-26)


### Added

* **frost:** add fail-closed approval receipt foundation ([#950](https://github.com/snfx-johaver/Athena/issues/950)) ([4ab3807](https://github.com/snfx-johaver/Athena/commit/4ab380742b3472ddff5bfec6a6488f1f0d5c88b1))

## [5.141.4](https://github.com/snfx-johaver/Athena/compare/v5.141.3...v5.141.4) (2026-12-25)


### Fixed

* **keeper:** migrate Frost proposal identity safely ([#975](https://github.com/snfx-johaver/Athena/issues/975)) ([212bc2e](https://github.com/snfx-johaver/Athena/commit/212bc2e261bad5820216bf7e8e05693f16ad71c3))

## [5.141.3](https://github.com/snfx-johaver/Athena/compare/v5.141.2...v5.141.3) (2026-12-25)


### Fixed

* **updater:** reschedule stale automatic releases ([#974](https://github.com/snfx-johaver/Athena/issues/974)) ([bfa7e49](https://github.com/snfx-johaver/Athena/commit/bfa7e49b36730211035b5f0557c77d691efe7c46))

## [5.141.2](https://github.com/snfx-johaver/Athena/compare/v5.141.1...v5.141.2) (2026-12-25)


### Fixed

* guard duplicate child spawn admissions ([#972](https://github.com/snfx-johaver/Athena/issues/972)) ([c164c10](https://github.com/snfx-johaver/Athena/commit/c164c1031a5dd719850eb4e77044140c8237265d))
* identify failed calls read stage ([#971](https://github.com/snfx-johaver/Athena/issues/971)) ([2504167](https://github.com/snfx-johaver/Athena/commit/25041679623c1ffd44a60bde64d78ff9c79f9759))
* identify updater preflight failure stages ([#968](https://github.com/snfx-johaver/Athena/issues/968)) ([a0dd22d](https://github.com/snfx-johaver/Athena/commit/a0dd22d2f97850c29990498be2787b920c8cd881))
* recognize frost in board publisher ([#969](https://github.com/snfx-johaver/Athena/issues/969)) ([ce11775](https://github.com/snfx-johaver/Athena/commit/ce11775a17e255c08a2fe41e1113e632b7e9f92a))
* report calendar coverage limits ([#973](https://github.com/snfx-johaver/Athena/issues/973)) ([0adc299](https://github.com/snfx-johaver/Athena/commit/0adc299fd2efbd74760b2aeda8bab9dea2cddbe2))
* retain delegated child history ([#970](https://github.com/snfx-johaver/Athena/issues/970)) ([d0729a9](https://github.com/snfx-johaver/Athena/commit/d0729a9658e9a2252a39ecf1cefc47de62bb1386))

## [5.141.1](https://github.com/snfx-johaver/Athena/compare/v5.141.0...v5.141.1) (2026-12-25)


### Fixed

* document persistent searxng network routing ([#966](https://github.com/snfx-johaver/Athena/issues/966)) ([59bf745](https://github.com/snfx-johaver/Athena/commit/59bf7458ca377c0495eba97e3a03fc0f8eedafc4))
* secure publisher staging permissions ([#967](https://github.com/snfx-johaver/Athena/issues/967)) ([24c08eb](https://github.com/snfx-johaver/Athena/commit/24c08eb0514c7c65f667ad3015fe51efb61d08d7))

## [5.141.0](https://github.com/snfx-johaver/Athena/compare/v5.140.2...v5.141.0) (2026-12-25)


### Added

* add guarded local session archiving ([#945](https://github.com/snfx-johaver/Athena/issues/945)) ([27ddfa0](https://github.com/snfx-johaver/Athena/commit/27ddfa04cb9a2b5af15c45b635fb36530884f913))
* extend remaining effects ledger boundaries ([#961](https://github.com/snfx-johaver/Athena/issues/961)) ([c3c50f2](https://github.com/snfx-johaver/Athena/commit/c3c50f213d889acc353c3f6285eeeaf27e5b1033))
* **frost:** add fixed live and background model slots ([#943](https://github.com/snfx-johaver/Athena/issues/943)) ([98025ee](https://github.com/snfx-johaver/Athena/commit/98025eebca2dfa6a1539038f433ed1491b4bb140))
* **openclaw:** scope Workshop access to Frost agents ([#944](https://github.com/snfx-johaver/Athena/issues/944)) ([c4f0acd](https://github.com/snfx-johaver/Athena/commit/c4f0acde10971c692fcca6c5773badaf3d11550d))
* **openclaw:** tune Tool Search and Workshop defaults ([#942](https://github.com/snfx-johaver/Athena/issues/942)) ([ee31807](https://github.com/snfx-johaver/Athena/commit/ee318076c92abb40b1173b23d536203f42143776))


### Fixed

* align rebuild test with workshop gate ([#964](https://github.com/snfx-johaver/Athena/issues/964)) ([de4997a](https://github.com/snfx-johaver/Athena/commit/de4997aedc0cafae973f3357ef71a0ca3c0d4e10))
* preserve slot baseline in graph regression ([#965](https://github.com/snfx-johaver/Athena/issues/965)) ([da94d4e](https://github.com/snfx-johaver/Athena/commit/da94d4e51e46ac8aa0905b47becf1f1dcfdb10d4))

## [5.140.2](https://github.com/snfx-johaver/Athena/compare/v5.140.1...v5.140.2) (2026-12-25)


### Fixed

* grant frost its graph tools ([#963](https://github.com/snfx-johaver/Athena/issues/963)) ([5660084](https://github.com/snfx-johaver/Athena/commit/56600841df2f7792fb1ef8f3bc6d711f5f299562))


### Documentation

* add owner standing authorisation ([#962](https://github.com/snfx-johaver/Athena/issues/962)) ([ca16deb](https://github.com/snfx-johaver/Athena/commit/ca16deb193372301287c004d923049c864f47ed6))

## [5.140.1](https://github.com/snfx-johaver/Athena/compare/v5.140.0...v5.140.1) (2026-12-25)


### Fixed

* re-key frost-mind graph grants to frost ([#960](https://github.com/snfx-johaver/Athena/issues/960)) ([628f57c](https://github.com/snfx-johaver/Athena/commit/628f57cfe1251bb47a1f9cdc1ee06a3b62aea739))

## [5.140.0](https://github.com/snfx-johaver/Athena/compare/v5.139.0...v5.140.0) (2026-12-24)


### Added

* **frost:** unify chat and Talk routing ([#946](https://github.com/snfx-johaver/Athena/issues/946)) ([b077883](https://github.com/snfx-johaver/Athena/commit/b0778833587679a8c2f8ad317ab82fec470ea048))


### Fixed

* align active Frost identity ([#957](https://github.com/snfx-johaver/Athena/issues/957)) ([66baf1d](https://github.com/snfx-johaver/Athena/commit/66baf1dbf68b7f8b68dc43746e2fedcdc0a45a4e))

## [5.139.0](https://github.com/snfx-johaver/Athena/compare/v5.138.1...v5.139.0) (2026-12-24)


### Added

* ledger native Microsoft To Do mutations ([#948](https://github.com/snfx-johaver/Athena/issues/948)) ([74a8c0b](https://github.com/snfx-johaver/Athena/commit/74a8c0b5292548996832a7ddce9f395c3b98eecc))

## [5.138.1](https://github.com/snfx-johaver/Athena/compare/v5.138.0...v5.138.1) (2026-12-23)


### Documentation

* align Frost architecture with Option B ([3ef8b0f](https://github.com/snfx-johaver/Athena/commit/3ef8b0fca6df4d3ea6f320113c74fe09f09576ac))

## [5.138.0](https://github.com/snfx-johaver/Athena/compare/v5.137.1...v5.138.0) (2026-12-23)


### Added

* add Frost effects ledger ([#934](https://github.com/snfx-johaver/Athena/issues/934)) ([4f9d13c](https://github.com/snfx-johaver/Athena/commit/4f9d13cc600dd3e7bb6dfdae0c25e328c17082cc))

## [5.137.1](https://github.com/snfx-johaver/Athena/compare/v5.137.0...v5.137.1) (2026-12-23)


### Fixed

* **calls:** require user review before dialing ([#937](https://github.com/snfx-johaver/Athena/issues/937)) ([a3acb11](https://github.com/snfx-johaver/Athena/commit/a3acb115cbdc0ee03e0c89d528de5a8d3818dd84))

## [5.137.0](https://github.com/snfx-johaver/Athena/compare/v5.136.5...v5.137.0) (2026-12-23)


### Added

* expose widget controls to native personas ([#936](https://github.com/snfx-johaver/Athena/issues/936)) ([e5f5c7a](https://github.com/snfx-johaver/Athena/commit/e5f5c7a5c7680f554a6aff4d8a3e42b7cf608b68))

## [5.136.5](https://github.com/snfx-johaver/Athena/compare/v5.136.4...v5.136.5) (2026-12-23)


### Fixed

* **admin:** align wake and retired settings ([#935](https://github.com/snfx-johaver/Athena/issues/935)) ([ef80ac1](https://github.com/snfx-johaver/Athena/commit/ef80ac13fc62dd468044c478170a2f2f0e0f03c4))

## [5.136.4](https://github.com/snfx-johaver/Athena/compare/v5.136.3...v5.136.4) (2026-12-23)


### Documentation

* consolidate the Frost reference architecture ([#933](https://github.com/snfx-johaver/Athena/issues/933)) ([19bf6f3](https://github.com/snfx-johaver/Athena/commit/19bf6f315e2a08c1f88e8a315f802ccbdd6f7ddd))

## [5.136.3](https://github.com/snfx-johaver/Athena/compare/v5.136.2...v5.136.3) (2026-12-23)


### Fixed

* align fresh OpenClaw image with live version ([#932](https://github.com/snfx-johaver/Athena/issues/932)) ([30418e0](https://github.com/snfx-johaver/Athena/commit/30418e0d1a44162511c2c5cd131e65cbf8bf0ac0))

## [5.136.2](https://github.com/snfx-johaver/Athena/compare/v5.136.1...v5.136.2) (2026-12-23)


### Fixed

* **release:** keep lockfile version in sync ([#931](https://github.com/snfx-johaver/Athena/issues/931)) ([8427f1c](https://github.com/snfx-johaver/Athena/commit/8427f1cb72bf653254913880aa76ded200f01828))

## [5.136.1](https://github.com/snfx-johaver/Athena/compare/v5.136.0...v5.136.1) (2026-12-23)


### Fixed

* persist wake trigger selection ([#930](https://github.com/snfx-johaver/Athena/issues/930)) ([f3b7d31](https://github.com/snfx-johaver/Athena/commit/f3b7d311604c11db245e85fe8d861dc556bee20e))

## [5.136.0](https://github.com/snfx-johaver/Athena/compare/v5.135.3...v5.136.0) (2026-12-23)


### Added

* relocate agent boards into site sections ([#893](https://github.com/snfx-johaver/Athena/issues/893)) ([b4475f8](https://github.com/snfx-johaver/Athena/commit/b4475f81f84dd80524d2e1a417cbff9373b796a5))

## [5.135.3](https://github.com/snfx-johaver/Athena/compare/v5.135.2...v5.135.3) (2026-12-22)


### Fixed

* restore communication and board views ([b4536bd](https://github.com/snfx-johaver/Athena/commit/b4536bdde7180ccba90f5901ecb5f560287a2d8a))

## [5.135.2](https://github.com/snfx-johaver/Athena/compare/v5.135.1...v5.135.2) (2026-12-22)


### Fixed

* **reader:** ignore offscreen keyboard blockers ([#928](https://github.com/snfx-johaver/Athena/issues/928)) ([c0887f2](https://github.com/snfx-johaver/Athena/commit/c0887f2b93393d7656dc1dee7c16a40e79d15bf7))

## [5.135.1](https://github.com/snfx-johaver/Athena/compare/v5.135.0...v5.135.1) (2026-12-22)


### Fixed

* **reader:** keep mobile controls unobscured ([#926](https://github.com/snfx-johaver/Athena/issues/926)) ([39ffcd2](https://github.com/snfx-johaver/Athena/commit/39ffcd241f94fd3b73e62ae3bfccd22242c3b5b9))

## [5.135.0](https://github.com/snfx-johaver/Athena/compare/v5.134.0...v5.135.0) (2026-12-22)


### Added

* **reader:** complete the integrated Social reading experience ([#921](https://github.com/snfx-johaver/Athena/issues/921)) ([ec6e28d](https://github.com/snfx-johaver/Athena/commit/ec6e28d45ec32701378692ec4767a094eaebd87d))


### Fixed

* **deps:** remediate HTML parser advisories ([#925](https://github.com/snfx-johaver/Athena/issues/925)) ([ea28333](https://github.com/snfx-johaver/Athena/commit/ea283339e278fd8d5d2742a4a83e47a750739044))
* **reader:** apply minimum font sizes ([#922](https://github.com/snfx-johaver/Athena/issues/922)) ([2027b43](https://github.com/snfx-johaver/Athena/commit/2027b437ec6be6a12090f780db88ba05779332d0))
* **reader:** scope reading theme surfaces ([#924](https://github.com/snfx-johaver/Athena/issues/924)) ([6fa595e](https://github.com/snfx-johaver/Athena/commit/6fa595e63b6b3e517e6b81052245a795ed32b7f1))
* **reader:** use saved Watch video URLs ([#923](https://github.com/snfx-johaver/Athena/issues/923)) ([f2c1839](https://github.com/snfx-johaver/Athena/commit/f2c18398849b35eb82a8c1a3fb2e3944bba08573))

## [5.134.0](https://github.com/snfx-johaver/Athena/compare/v5.133.0...v5.134.0) (2026-12-22)


### Added

* **media:** add browser Spotify playback and clarify inactive queues ([38ba7d2](https://github.com/snfx-johaver/Athena/commit/38ba7d2d43e20ee4c002bdf944fcbcc66302ff49))

## [5.133.0](https://github.com/snfx-johaver/Athena/compare/v5.132.1...v5.133.0) (2026-12-22)


### Added

* **social:** theme Reader and add illustrated swipe pages ([#899](https://github.com/snfx-johaver/Athena/issues/899)) ([1362b42](https://github.com/snfx-johaver/Athena/commit/1362b420e98a3d71fbac4895e369778230d27f5e))

## [5.132.1](https://github.com/snfx-johaver/Athena/compare/v5.132.0...v5.132.1) (2026-12-22)


### Fixed

* **reader:** inherit themed music surfaces ([#898](https://github.com/snfx-johaver/Athena/issues/898)) ([bc84373](https://github.com/snfx-johaver/Athena/commit/bc84373b6abe7c87e097fd4b6c8936afdb3cf66b))
* **reader:** integrate Spotify queue and Sonos controls ([#897](https://github.com/snfx-johaver/Athena/issues/897)) ([fa8c238](https://github.com/snfx-johaver/Athena/commit/fa8c238df1098bed9845fab10618e5fccb77b7a5))

## [5.132.0](https://github.com/snfx-johaver/Athena/compare/v5.131.5...v5.132.0) (2026-12-22)


### Added

* **social:** add integrated Reader and navigation ([#894](https://github.com/snfx-johaver/Athena/issues/894)) ([66a9ec7](https://github.com/snfx-johaver/Athena/commit/66a9ec7539653eb28a1b718cdf9830b0908322e4))


### Fixed

* **social:** correct reader release regressions ([#895](https://github.com/snfx-johaver/Athena/issues/895)) ([47b9c5d](https://github.com/snfx-johaver/Athena/commit/47b9c5df36e13860ba1547493d2e32143780f3f3))
* **test:** provide board navigation globals to HUB fixture ([#896](https://github.com/snfx-johaver/Athena/issues/896)) ([4638c0d](https://github.com/snfx-johaver/Athena/commit/4638c0d7622256f261f40c7e330d2f8911f60389))

## [5.131.5](https://github.com/snfx-johaver/Athena/compare/v5.131.4...v5.131.5) (2026-12-22)


### Fixed

* **updater:** record failure reason codes ([#892](https://github.com/snfx-johaver/Athena/issues/892)) ([44bca91](https://github.com/snfx-johaver/Athena/commit/44bca918960904407d648b257e0552c418081109))

## [5.131.4](https://github.com/snfx-johaver/Athena/compare/v5.131.3...v5.131.4) (2026-12-22)


### Fixed

* **admin:** match button icons to their actions ([#891](https://github.com/snfx-johaver/Athena/issues/891)) ([ad15110](https://github.com/snfx-johaver/Athena/commit/ad15110157d3cabf858b48c87af7bbbedc94f953))

## [5.131.3](https://github.com/snfx-johaver/Athena/compare/v5.131.2...v5.131.3) (2026-12-21)


### Fixed

* **updater:** distinguish idle unknown native work ([#889](https://github.com/snfx-johaver/Athena/issues/889)) ([0a278a8](https://github.com/snfx-johaver/Athena/commit/0a278a8da041e3f26ad2765ce875edac1b5a5984))

## [5.131.2](https://github.com/snfx-johaver/Athena/compare/v5.131.1...v5.131.2) (2026-12-21)


### Fixed

* **media:** preserve reviewed existing deployment on activation ([#890](https://github.com/snfx-johaver/Athena/issues/890)) ([37c092a](https://github.com/snfx-johaver/Athena/commit/37c092aeb2e19a22643f4033c18bce00bb54af42))

## [5.131.1](https://github.com/snfx-johaver/Athena/compare/v5.131.0...v5.131.1) (2026-12-21)


### Fixed

* **updater:** report unknown native run linkage explicitly ([#888](https://github.com/snfx-johaver/Athena/issues/888)) ([6d01ad3](https://github.com/snfx-johaver/Athena/commit/6d01ad30e6e79305579eba23e6b756396c1407c8))

## [5.131.0](https://github.com/snfx-johaver/Athena/compare/v5.130.1...v5.131.0) (2026-12-21)


### Added

* **frost:** share cached calendar and weather fast paths ([#887](https://github.com/snfx-johaver/Athena/issues/887)) ([eee2f6d](https://github.com/snfx-johaver/Athena/commit/eee2f6d76b85a42ec62f17b433b2b4a7be5a471d))

## [5.130.1](https://github.com/snfx-johaver/Athena/compare/v5.130.0...v5.130.1) (2026-12-21)


### Fixed

* reconcile stale tasks during bootstrap preflight ([#885](https://github.com/snfx-johaver/Athena/issues/885)) ([38623e0](https://github.com/snfx-johaver/Athena/commit/38623e0d8abdcefd2952687cd3ac51ee78e153a4))

## [5.130.0](https://github.com/snfx-johaver/Athena/compare/v5.129.2...v5.130.0) (2026-12-21)


### Added

* **updater:** auto-apply signed releases and reconcile stale tasks ([#884](https://github.com/snfx-johaver/Athena/issues/884)) ([4d2aca6](https://github.com/snfx-johaver/Athena/commit/4d2aca672bbbcbfe2e1179f31d1335bc67f64dbe))

## [5.129.2](https://github.com/snfx-johaver/Athena/compare/v5.129.1...v5.129.2) (2026-12-21)


### Fixed

* **updater:** preserve database on update failure ([#883](https://github.com/snfx-johaver/Athena/issues/883)) ([d22a4be](https://github.com/snfx-johaver/Athena/commit/d22a4bea5cb8fed8537da86735352455e292a559))

## [5.129.1](https://github.com/snfx-johaver/Athena/compare/v5.129.0...v5.129.1) (2026-12-20)


### Fixed

* separate Publisher alignment from deployment ([#882](https://github.com/snfx-johaver/Athena/issues/882)) ([e6428de](https://github.com/snfx-johaver/Athena/commit/e6428ded347e596a038ecc895b056c3a9d74edc4))

## [5.129.0](https://github.com/snfx-johaver/Athena/compare/v5.128.14...v5.129.0) (2026-12-20)


### Added

* **frost:** route voice and mind per turn ([#873](https://github.com/snfx-johaver/Athena/issues/873)) ([fddde35](https://github.com/snfx-johaver/Athena/commit/fddde3572340c8aaf02f5a14e914bcb526240a7c))


### Fixed

* **frost:** initialize routing before Keeper recall ([#880](https://github.com/snfx-johaver/Athena/issues/880)) ([286bcff](https://github.com/snfx-johaver/Athena/commit/286bcff51dc48603b7d7eefc2b1506db04692c6a))
* guard duplicate voice capture ([#870](https://github.com/snfx-johaver/Athena/issues/870)) ([3237208](https://github.com/snfx-johaver/Athena/commit/323720822c483747f5c06ae750230927ad6e3d71))
* **media:** preserve module selection after startup failures ([#872](https://github.com/snfx-johaver/Athena/issues/872)) ([33e611d](https://github.com/snfx-johaver/Athena/commit/33e611df210f47b4fc43aa2ca0ba2ed57fdc34cd))


### Documentation

* adopt ATHENA per-turn routing ([#866](https://github.com/snfx-johaver/Athena/issues/866)) ([8ad47a5](https://github.com/snfx-johaver/Athena/commit/8ad47a5e9079de33707af43249e44f2083467fbe))

## [5.128.14](https://github.com/snfx-johaver/Athena/compare/v5.128.13...v5.128.14) (2026-12-20)


### Fixed

* **deploy:** wait for Gateway Publisher readiness ([#869](https://github.com/snfx-johaver/Athena/issues/869)) ([3560923](https://github.com/snfx-johaver/Athena/commit/3560923f135ad2ab9269fd342d0a677c6a9e70a6))

## [5.128.13](https://github.com/snfx-johaver/Athena/compare/v5.128.12...v5.128.13) (2026-12-20)


### Fixed

* validate Publisher checkpoint paths and selection ([#868](https://github.com/snfx-johaver/Athena/issues/868)) ([47aaa3e](https://github.com/snfx-johaver/Athena/commit/47aaa3e6bdec165a2611ecb974afd198a657e40e))

## [5.128.12](https://github.com/snfx-johaver/Athena/compare/v5.128.11...v5.128.12) (2026-12-20)


### Fixed

* **openclaw:** align Board Publisher with signed releases ([#862](https://github.com/snfx-johaver/Athena/issues/862)) ([7aab192](https://github.com/snfx-johaver/Athena/commit/7aab192afa531a8d2325b19d2053a059a9840c6f))

## [5.128.11](https://github.com/snfx-johaver/Athena/compare/v5.128.10...v5.128.11) (2026-12-19)


### Fixed

* report transcript evidence counts ([#861](https://github.com/snfx-johaver/Athena/issues/861)) ([e6a0588](https://github.com/snfx-johaver/Athena/commit/e6a058859a1355b604cd458f937ac677e371e830))

## [5.128.10](https://github.com/snfx-johaver/Athena/compare/v5.128.9...v5.128.10) (2026-12-19)


### Fixed

* bind acceptance results to task snapshots ([#860](https://github.com/snfx-johaver/Athena/issues/860)) ([f8888f9](https://github.com/snfx-johaver/Athena/commit/f8888f963e27f4cc10ae7df9d9599a8bc83b40d2))

## [5.128.9](https://github.com/snfx-johaver/Athena/compare/v5.128.8...v5.128.9) (2026-12-19)


### Fixed

* route calendar reads through Frost Mind ([#859](https://github.com/snfx-johaver/Athena/issues/859)) ([4b9d878](https://github.com/snfx-johaver/Athena/commit/4b9d8780f92e2ec1c8fef33a1edc7df1d411c27a))

## [5.128.8](https://github.com/snfx-johaver/Athena/compare/v5.128.7...v5.128.8) (2026-12-19)


### Fixed

* normalize filler in voice fast paths ([#858](https://github.com/snfx-johaver/Athena/issues/858)) ([055268c](https://github.com/snfx-johaver/Athena/commit/055268c98d4379a0dfa1e2e05a055329ec930e59))

## [5.128.7](https://github.com/snfx-johaver/Athena/compare/v5.128.6...v5.128.7) (2026-12-19)


### Fixed

* prevent stale voice acceptance evidence attribution ([#856](https://github.com/snfx-johaver/Athena/issues/856)) ([a41ae43](https://github.com/snfx-johaver/Athena/commit/a41ae436fc7c2e945cd690591f2bcbce513ac0b6))

## [5.128.6](https://github.com/snfx-johaver/Athena/compare/v5.128.5...v5.128.6) (2026-12-19)


### Fixed

* route weather requests with filler words ([#853](https://github.com/snfx-johaver/Athena/issues/853)) ([f63e579](https://github.com/snfx-johaver/Athena/commit/f63e57987b3017bc4a68a94079bd54e7e2c97a75))

## [5.128.5](https://github.com/snfx-johaver/Athena/compare/v5.128.4...v5.128.5) (2026-12-19)


### Fixed

* preserve voice acceptance evidence on browser failures ([#852](https://github.com/snfx-johaver/Athena/issues/852)) ([23d6ec2](https://github.com/snfx-johaver/Athena/commit/23d6ec22513640f38b79fc7eb61d98d757a0df0f))

## [5.128.4](https://github.com/snfx-johaver/Athena/compare/v5.128.3...v5.128.4) (2026-12-19)


### Fixed

* show holding status for slow typed chat ([f67b42a](https://github.com/snfx-johaver/Athena/commit/f67b42a55d820b80835550d21ef41bb5b4acce48))

## [5.128.3](https://github.com/snfx-johaver/Athena/compare/v5.128.2...v5.128.3) (2026-12-19)


### Fixed

* answer English weather forecasts after voice handoff ([#844](https://github.com/snfx-johaver/Athena/issues/844)) ([0d4a702](https://github.com/snfx-johaver/Athena/commit/0d4a702b04ea697407fcd5555d4aecebf0972c24))
* **frost:** record foreground cap telemetry ([#845](https://github.com/snfx-johaver/Athena/issues/845)) ([1a82706](https://github.com/snfx-johaver/Athena/commit/1a8270691d05ce5716e960d715b0ff965a1e6249))
* normalize conversational fast-path requests ([930b83c](https://github.com/snfx-johaver/Athena/commit/930b83c5f80ddf8c82ac80751a9c2f27f4946c5b))
* provide a holding line for slow voice turns ([#843](https://github.com/snfx-johaver/Athena/issues/843)) ([c03523d](https://github.com/snfx-johaver/Athena/commit/c03523ddc184e86a267d70939e352c2a7c3d69c6))

## [5.128.2](https://github.com/snfx-johaver/Athena/compare/v5.128.1...v5.128.2) (2026-12-19)


### Fixed

* allow household temperature settings in admin ([#842](https://github.com/snfx-johaver/Athena/issues/842)) ([16b8e47](https://github.com/snfx-johaver/Athena/commit/16b8e47176e8535ddd0d87dbfc1f3f6c1eff54e5))

## [5.128.1](https://github.com/snfx-johaver/Athena/compare/v5.128.0...v5.128.1) (2026-12-19)


### Fixed

* support exact household temperature sensors ([#841](https://github.com/snfx-johaver/Athena/issues/841)) ([bd01704](https://github.com/snfx-johaver/Athena/commit/bd017042b8b3c5915dd1a83cf2af2b80763669e8))

## [5.128.0](https://github.com/snfx-johaver/Athena/compare/v5.127.1...v5.128.0) (2026-12-19)


### Added

* **keeper:** add owner-reviewed turn proposals ([#838](https://github.com/snfx-johaver/Athena/issues/838)) ([931166d](https://github.com/snfx-johaver/Athena/commit/931166d52e6b810bbbc2dbdc91b070b8225339af))


### Fixed

* **keeper:** cover turn proposals in migration regression ([#839](https://github.com/snfx-johaver/Athena/issues/839)) ([1148254](https://github.com/snfx-johaver/Athena/commit/1148254abe17c6f4f6528a643f22d654b44a3bc1))
* **keeper:** wire proposal service in presentation fixture ([#840](https://github.com/snfx-johaver/Athena/issues/840)) ([4ee6588](https://github.com/snfx-johaver/Athena/commit/4ee6588f8fbc520f564ff0102d4c167f6ee2cf1e))

## [5.127.1](https://github.com/snfx-johaver/Athena/compare/v5.127.0...v5.127.1) (2026-12-19)


### Fixed

* measure first native chat turns ([#837](https://github.com/snfx-johaver/Athena/issues/837)) ([e693533](https://github.com/snfx-johaver/Athena/commit/e693533a8ef72a1903ab4d40a2b3c640da5df217))

## [5.127.0](https://github.com/snfx-johaver/Athena/compare/v5.126.6...v5.127.0) (2026-12-19)


### Added

* **keeper:** quote uniquely matched entity facts ([#836](https://github.com/snfx-johaver/Athena/issues/836)) ([1c2a000](https://github.com/snfx-johaver/Athena/commit/1c2a00040dd90676769dc4deaabcf8a3093489cf))

## [5.126.6](https://github.com/snfx-johaver/Athena/compare/v5.126.5...v5.126.6) (2026-12-19)


### Fixed

* **keeper:** record content-free recall decisions ([#834](https://github.com/snfx-johaver/Athena/issues/834)) ([2a4ddb9](https://github.com/snfx-johaver/Athena/commit/2a4ddb9ccbd05b8d758a38b162f89896519b0a3f))

## [5.126.5](https://github.com/snfx-johaver/Athena/compare/v5.126.4...v5.126.5) (2026-12-19)


### Fixed

* **graph:** distinguish extraction output contract rejections ([#833](https://github.com/snfx-johaver/Athena/issues/833)) ([96e25a4](https://github.com/snfx-johaver/Athena/commit/96e25a4d38362954567f2682abb38632f3d6a2a2))

## [5.126.4](https://github.com/snfx-johaver/Athena/compare/v5.126.3...v5.126.4) (2026-12-19)


### Fixed

* **graph:** stream message staging and batch source admission ([#831](https://github.com/snfx-johaver/Athena/issues/831)) ([f0fbcc6](https://github.com/snfx-johaver/Athena/commit/f0fbcc63328642c91a7db7d02d52c4bab659f9fa))


### Performance

* scope keeper recall visibility checks ([#832](https://github.com/snfx-johaver/Athena/issues/832)) ([349cc30](https://github.com/snfx-johaver/Athena/commit/349cc30c4caea796a61afcddf1f69d3d2c5aed31))

## [5.126.3](https://github.com/snfx-johaver/Athena/compare/v5.126.2...v5.126.3) (2026-12-19)


### Fixed

* **keeper:** allow bounded explicit recall retrieval ([#830](https://github.com/snfx-johaver/Athena/issues/830)) ([7c382fc](https://github.com/snfx-johaver/Athena/commit/7c382fcfad4409ddd1a47557c5babb734c1e34f1))

## [5.126.2](https://github.com/snfx-johaver/Athena/compare/v5.126.1...v5.126.2) (2026-12-19)


### Fixed

* preserve Keeper recall diagnostic status ([#829](https://github.com/snfx-johaver/Athena/issues/829)) ([617eae7](https://github.com/snfx-johaver/Athena/commit/617eae782ab4f17906283d6edd6fc5889ee92b64))

## [5.126.1](https://github.com/snfx-johaver/Athena/compare/v5.126.0...v5.126.1) (2026-12-19)


### Fixed

* **frost:** retire legacy plugin authorities ([#828](https://github.com/snfx-johaver/Athena/issues/828)) ([b6e2952](https://github.com/snfx-johaver/Athena/commit/b6e295208f2e3850e1bb36f3805f37868cb1ca61))

## [5.126.0](https://github.com/snfx-johaver/Athena/compare/v5.125.1...v5.126.0) (2026-12-19)


### Added

* **keeper:** seed vectors from verified staging intersection ([80ea768](https://github.com/snfx-johaver/Athena/commit/80ea76878005d32d8840e771e5676f4dbc7b6be1))
* **keeper:** seed vectors from verified staging intersection ([#825](https://github.com/snfx-johaver/Athena/issues/825)) ([4847e04](https://github.com/snfx-johaver/Athena/commit/4847e04441099ee34889a6b9a7c3d9c943c360af))


### Fixed

* **docker:** ship Keeper Nomic cutover entrypoint ([1bb893d](https://github.com/snfx-johaver/Athena/commit/1bb893d2497a9ec55ec5a8175e5f9654eacfb20d))
* **frost:** preserve unchanged embedding credential ([afc5b23](https://github.com/snfx-johaver/Athena/commit/afc5b23700f80ebac060d3be3ea47fdde05e3cbd))
* **keeper:** accept original isolated-stage receipts ([25967ac](https://github.com/snfx-johaver/Athena/commit/25967acebec88fafe18c78bda5e552b5db5609dc))
* **keeper:** accept original isolated-stage receipts ([#827](https://github.com/snfx-johaver/Athena/issues/827)) ([1c1af02](https://github.com/snfx-johaver/Athena/commit/1c1af029bb5a67085ffe3a2243892b1fe7f6d406))
* **keeper:** gate nomic staging on sample parity ([2306f69](https://github.com/snfx-johaver/Athena/commit/2306f69cb9909b1c8e38ef05cb50d10d28e39b31))
* **preservation:** fingerprint served asset aliases ([#822](https://github.com/snfx-johaver/Athena/issues/822)) ([c86a237](https://github.com/snfx-johaver/Athena/commit/c86a23788c1783448cd22459e34b764e40ec377d))
* **voice:** route browser talk by native agent ([#826](https://github.com/snfx-johaver/Athena/issues/826)) ([2c32865](https://github.com/snfx-johaver/Athena/commit/2c328652a7d6cfb4715120a257b256f87c9e1b3f))
* **voice:** route browser Talk through configured agent ([#821](https://github.com/snfx-johaver/Athena/issues/821)) ([d7b4f6f](https://github.com/snfx-johaver/Athena/commit/d7b4f6f54a0bd2f27c9c5eef5b74892035191820))


### Maintenance

* retain merged Keeper lane history ([7bec259](https://github.com/snfx-johaver/Athena/commit/7bec259287870b336acf1844d90f55f61e050791))
* sync keeper staging lane with main ([246da5d](https://github.com/snfx-johaver/Athena/commit/246da5db68987842e11417c563b328c2fa7566ce))
* sync keeper staging lane with main ([94088a8](https://github.com/snfx-johaver/Athena/commit/94088a809c47c7ebabdb9f3a9c7e300c17a92896))
* sync verified seed source baseline ([d9775b2](https://github.com/snfx-johaver/Athena/commit/d9775b22cf77dfb00d99891d8fe6b4ffb92ff781))

## [5.125.1](https://github.com/snfx-johaver/Athena/compare/v5.125.0...v5.125.1) (2026-12-18)


### Fixed

* **frost:** retire legacy main plugin grants ([#820](https://github.com/snfx-johaver/Athena/issues/820)) ([8077bc2](https://github.com/snfx-johaver/Athena/commit/8077bc2da48c3b3bc8c8e84d734cc8d8bb2ad13d))

## [5.125.0](https://github.com/snfx-johaver/Athena/compare/v5.124.0...v5.125.0) (2026-12-18)


### Added

* **voice:** add stock voice runtime and native mind handoff ([#798](https://github.com/snfx-johaver/Athena/issues/798)) ([1b300f4](https://github.com/snfx-johaver/Athena/commit/1b300f42fc0e29e14e9e9c11c4b70f8cc32419d3))


### Fixed

* **docker:** ship Keeper Nomic cutover entrypoint ([#818](https://github.com/snfx-johaver/Athena/issues/818)) ([7becb83](https://github.com/snfx-johaver/Athena/commit/7becb83d8e290c09690410660742af0a071afa18))

## [5.124.0](https://github.com/snfx-johaver/Athena/compare/v5.123.2...v5.124.0) (2026-12-18)


### Added

* **frost:** generate v4.1 agent roster ([#794](https://github.com/snfx-johaver/Athena/issues/794)) ([57aa13a](https://github.com/snfx-johaver/Athena/commit/57aa13af7ed76fbb24a502fd709ba0b61a52f785))
* **preservation:** map and compare dependent site surfaces ([#816](https://github.com/snfx-johaver/Athena/issues/816)) ([9a2d830](https://github.com/snfx-johaver/Athena/commit/9a2d830c0497d90f76038216161bf7fa210be8fc))


### Fixed

* **ci:** document graph admission and check layout in fast CI ([#817](https://github.com/snfx-johaver/Athena/issues/817)) ([e9ff9cf](https://github.com/snfx-johaver/Athena/commit/e9ff9cf2e6b323d528449e861b295479ebe28487))
* **graph:** admit bounded local inference in staging runtime ([#815](https://github.com/snfx-johaver/Athena/issues/815)) ([c27fd7e](https://github.com/snfx-johaver/Athena/commit/c27fd7e5645441484e48c1bf8bcf2c15606e11ab))
* settle native clock template answers ([#814](https://github.com/snfx-johaver/Athena/issues/814)) ([92d2f37](https://github.com/snfx-johaver/Athena/commit/92d2f37ed2b7cb0645fccd4f7d05c94e2315ba72))

## [5.123.2](https://github.com/snfx-johaver/Athena/compare/v5.123.1...v5.123.2) (2026-12-18)


### Fixed

* **keeper:** hold unverified memory review ([#813](https://github.com/snfx-johaver/Athena/issues/813)) ([7a55fd7](https://github.com/snfx-johaver/Athena/commit/7a55fd71ffcbb072a17d31281a939622ebd4edbe))

## [5.123.1](https://github.com/snfx-johaver/Athena/compare/v5.123.0...v5.123.1) (2026-12-18)


### Fixed

* **checkpoint:** verify started deployment writers ([58aec65](https://github.com/snfx-johaver/Athena/commit/58aec65c27d4f4ad5adc16ac53c19e3016797487))
* **frost:** answer forecasts and time without model dispatch ([6a5f88d](https://github.com/snfx-johaver/Athena/commit/6a5f88d586f02362e49926473b4a37aa2cbe1e2b))

## [5.123.0](https://github.com/snfx-johaver/Athena/compare/v5.122.2...v5.123.0) (2026-12-18)


### Added

* **deploy:** add manual full checkpoint route [skip release] ([#779](https://github.com/snfx-johaver/Athena/issues/779)) ([dbdad6f](https://github.com/snfx-johaver/Athena/commit/dbdad6fbbab97cc55f7e5ede4b9089804b18356e))


### Fixed

* **checkpoint:** bind OCI archives to runtime image identities ([4b8913a](https://github.com/snfx-johaver/Athena/commit/4b8913a20ec8a3cfca450fa34de924ff9ea27413))
* **checkpoint:** retain named-volume archive ownership ([816b798](https://github.com/snfx-johaver/Athena/commit/816b798c9fb32b55bf9759f3a6b47d725e509778))
* **deploy:** expand OpenClaw archive hardlinks [skip release] ([#789](https://github.com/snfx-johaver/Athena/issues/789)) ([db67b83](https://github.com/snfx-johaver/Athena/commit/db67b83348c88ac0c21c23cd7c5982b30887184b))
* **deploy:** stop writers before checkpoint [skip release] ([d4564d1](https://github.com/snfx-johaver/Athena/commit/d4564d173bbb5b0d06b76e94ef0d8c000ae191e4))
* **deploy:** support non-root restore and legacy checkpoints [skip release] ([#790](https://github.com/snfx-johaver/Athena/issues/790)) ([28aad0e](https://github.com/snfx-johaver/Athena/commit/28aad0e68e35df94951666bdd31953acda1cd798))
* **frost:** bound weather and household fast paths ([3a06a9b](https://github.com/snfx-johaver/Athena/commit/3a06a9babd099a76a2c482593a7d134634fa9ea4))
* **frost:** ship queued XTTS acknowledgement audio [skip release] ([4b94a26](https://github.com/snfx-johaver/Athena/commit/4b94a26d20034eaadf22b1e6c0d1287c3503afd2))
* **hearth:** reject error-marked office readings [skip release] ([877b779](https://github.com/snfx-johaver/Athena/commit/877b779954e0bd289250d330dc5d7a22f6f7ad8e))
* **keeper:** add bounded deterministic recall [skip release] ([0f29063](https://github.com/snfx-johaver/Athena/commit/0f290639e14231d72d9c9bbe28c57e18df4eae45))
* **keeper:** defer ontology serializer dependency [skip release] ([3f89c1e](https://github.com/snfx-johaver/Athena/commit/3f89c1e4222a5da74f23f9dd12ea5d2023eb5c20))
* **keeper:** disable stock dreaming in v4 source config [skip release] ([c0c60ea](https://github.com/snfx-johaver/Athena/commit/c0c60eaa6c10e78e14ab6a8bcd936dba584cf12a))
* **keeper:** gate Nomic staging on 50-sample parity [skip release] ([54c4e6f](https://github.com/snfx-johaver/Athena/commit/54c4e6f5b4c0db82f211154dd8ec31e270fd4ea8))
* **keeper:** report staging graph count parity [skip release] ([ec83f5b](https://github.com/snfx-johaver/Athena/commit/ec83f5b4124e51606d8ea0db0a00d3ab5783f398))
* **social:** honor saved inference settings for embeddings [skip release] ([4e9df26](https://github.com/snfx-johaver/Athena/commit/4e9df268d89b3efd5c35de2547785fc17f89b017))
* validate chat measurement terminal outcomes [skip release] ([bc71907](https://github.com/snfx-johaver/Athena/commit/bc719073e9f19ac3dfeaf368ed384ad4b605fbeb))


### Documentation

* list chat measurement regression suite ([5b6af06](https://github.com/snfx-johaver/Athena/commit/5b6af06f85357e3009720d84d9ffcc30ed5d6cc1))

## [5.122.2](https://github.com/snfx-johaver/Athena/compare/v5.122.1...v5.122.2) (2026-12-18)


### Added

* **activity:** restore native route widget controls ([#783](https://github.com/snfx-johaver/Athena/issues/783)) [skip release] ([6688ec1](https://github.com/snfx-johaver/Athena/commit/6688ec14d84a33ceb9c803f5f03846e8392a5132))
* **keeper:** inject bounded recall context [skip release] ([840ab48](https://github.com/snfx-johaver/Athena/commit/840ab485657c5b23bac7dc2ab7ecec3a3185973d))
* **keeper:** queue memory proposals for review [skip release] ([61a5d60](https://github.com/snfx-johaver/Athena/commit/61a5d605a7ba71e473f4aba61a144b7bd404488a))
* **keeper:** queue short-term memory proposals for review ([a8ac7a2](https://github.com/snfx-johaver/Athena/commit/a8ac7a276e27c9c16a5d5fa2b7c7d945b5506f72))
* **keeper:** restore staging-only graph rebuild worker ([#784](https://github.com/snfx-johaver/Athena/issues/784)) [skip release] ([778f114](https://github.com/snfx-johaver/Athena/commit/778f11487c6500cad1513a8b74dd04adaa7ef88b))
* **keeper:** stage complete nomic reindex [skip release] ([0ec35ce](https://github.com/snfx-johaver/Athena/commit/0ec35ce3ea97575760e88280dacabfa4351b7de8))


### Fixed

* **activity:** scope request widget styles to its component root ([#786](https://github.com/snfx-johaver/Athena/issues/786)) ([0657040](https://github.com/snfx-johaver/Athena/commit/0657040a65c3abd1a4955bd4a77571bde8148f41))
* add server-side chat turn timing ([bb38e2b](https://github.com/snfx-johaver/Athena/commit/bb38e2b13ac6a17b9fca0149c4d5af37efc43b9a))
* bracket voice chat request timings ([648ac33](https://github.com/snfx-johaver/Athena/commit/648ac3326c4377721564b163360a4414b00b763f))
* **chat:** measure the first three server turns [skip release] ([11ace6a](https://github.com/snfx-johaver/Athena/commit/11ace6ad7d462e7881d872651fddf5367a8cf092))
* **hearth:** add opt-in exact office reads ([4e9aea2](https://github.com/snfx-johaver/Athena/commit/4e9aea2abc66f8de73b222c4c2deac002de15a86))
* **hearth:** add opt-in exact office reads [skip release] ([bafb02a](https://github.com/snfx-johaver/Athena/commit/bafb02a3e7b80e02cac0e90d0a431bb68a1a66c2))
* **hearth:** defer office read authority ([72d5199](https://github.com/snfx-johaver/Athena/commit/72d51999266caaf2d88b8a897ef9b752cf503ac2))
* **hearth:** enforce delegated office reads ([a3c396b](https://github.com/snfx-johaver/Athena/commit/a3c396b5945e24b18e75d052ae898bf13bec8915))
* **hearth:** preserve office climate temperature ([debfef2](https://github.com/snfx-johaver/Athena/commit/debfef205738cd0af1096cdee0107bd5072efaf6))
* isolate server chat timing telemetry ([cf0121b](https://github.com/snfx-johaver/Athena/commit/cf0121b2c629871b490bd725ce0a3f756e7de9b7))
* **keeper:** restrict and expose memory proposal review ([24f8b50](https://github.com/snfx-johaver/Athena/commit/24f8b5028c1693b87c0def05d38bae603cbc9e1e))
* **keeper:** use native deferred dispatch allow-list ([ff5f761](https://github.com/snfx-johaver/Athena/commit/ff5f761696555cd89308281418544559940c6978))
* limit chat timing to first three turns ([6cee9e6](https://github.com/snfx-johaver/Athena/commit/6cee9e6574808669b37e4426cfdcdfd6fe01692a))
* make server timing records failure-aware ([faa8f77](https://github.com/snfx-johaver/Athena/commit/faa8f772858eded311fcb10bcaca1183dba7458f))
* mark llama timing correlation as controlled-only ([fa02208](https://github.com/snfx-johaver/Athena/commit/fa02208c0351b268241b27917aa470b0822cd297))
* remove browser timing instrumentation ([210db37](https://github.com/snfx-johaver/Athena/commit/210db37dbe2cb6458b6128b10c40af1da81eff24))
* report honest server chat timing availability ([ac99761](https://github.com/snfx-johaver/Athena/commit/ac997617a203651b6b9b54d021f9a91d28bf3b40))
* **tests:** document HEARTH office read suite ([1d7c23a](https://github.com/snfx-johaver/Athena/commit/1d7c23a1bf6a78c1cd0892d40425934e7ca49ed9))


### Documentation

* **keeper:** document review queue and source constraints ([d33bb93](https://github.com/snfx-johaver/Athena/commit/d33bb932b5682d24d705e168839e19351760f688))


### Maintenance

* **activity:** align attention wiring with native filters ([#785](https://github.com/snfx-johaver/Athena/issues/785)) ([dbc9499](https://github.com/snfx-johaver/Athena/commit/dbc949988223195b3e873a7e1d8e34af23776b63))
* validate retired backend endpoints [skip release] ([d4c58a6](https://github.com/snfx-johaver/Athena/commit/d4c58a66541e027fe91ba6be042a83f9e4525bff))

## [5.122.1](https://github.com/snfx-johaver/Athena/compare/v5.122.0...v5.122.1) (2026-12-18)


### Added

* add opt-in dedicated embedding route ([4ae9be6](https://github.com/snfx-johaver/Athena/commit/4ae9be6f992a5df1e71b3a7ad7cfcbee87be7f8b))
* add opt-in dedicated embedding route [skip release] ([1fe40a1](https://github.com/snfx-johaver/Athena/commit/1fe40a1c7b8bccb544cc7bac2b43b68ebed40b5c))
* compare selected site section projections ([919b2f2](https://github.com/snfx-johaver/Athena/commit/919b2f2b569d849f36dde8aa5d2cde937509e72a))
* compare selected site section projections [skip release] ([dabf520](https://github.com/snfx-johaver/Athena/commit/dabf520e9dc1463e3aea74ae5a35d75988deef48)), closes [#755](https://github.com/snfx-johaver/Athena/issues/755)
* **frost:** answer pure greetings with local template ([8bd880a](https://github.com/snfx-johaver/Athena/commit/8bd880a5341f1acf756852bd543ced1a8e34b6dc))
* inventory stored section source dependencies ([75bb6a5](https://github.com/snfx-johaver/Athena/commit/75bb6a52651603b1bc3e299e345dfbaedd83b87c))
* stage isolated Keeper embedding generations ([0c84460](https://github.com/snfx-johaver/Athena/commit/0c84460f6a6de993859d09c3c473acca9c222ab7))
* stage isolated Keeper embedding generations [skip release] ([efa0a48](https://github.com/snfx-johaver/Athena/commit/efa0a482cd8dacf05bfb1697726d196eff37f4a1)), closes [#773](https://github.com/snfx-johaver/Athena/issues/773)


### Fixed

* answer standalone greetings without a model [skip release] ([cb375c0](https://github.com/snfx-johaver/Athena/commit/cb375c0778cee121ce313b3e9a1943d66a668d1a)), closes [#774](https://github.com/snfx-johaver/Athena/issues/774)
* **frost:** include named and English greetings ([4cf58ae](https://github.com/snfx-johaver/Athena/commit/4cf58aebfbf7fe7db92a5d7a78c4fc203e059662))
* **frost:** support completion token limit field ([ed320c7](https://github.com/snfx-johaver/Athena/commit/ed320c7da0c9535d482bb23d93884ed5a4f08f48))
* **frost:** support completion token limit field ([#772](https://github.com/snfx-johaver/Athena/issues/772)) ([889bf1c](https://github.com/snfx-johaver/Athena/commit/889bf1c9b05501ea3d91973569219226cb39ddc4))
* **openclaw:** preserve delegated hearth tools ([1aa8773](https://github.com/snfx-johaver/Athena/commit/1aa8773cce40094d67793c6c8e80e897602aa007))
* **openclaw:** preserve delegated hearth tools ([64b156c](https://github.com/snfx-johaver/Athena/commit/64b156c07752abeabd630990ba754c21a884722e))
* **openclaw:** preserve fail-closed delegation ceiling ([94191fb](https://github.com/snfx-johaver/Athena/commit/94191fbc621e1e906897a307659c45d8c282e41d))
* **openclaw:** preserve fail-closed delegation ceiling ([2df8dbd](https://github.com/snfx-johaver/Athena/commit/2df8dbdd74ceb7f85ed42f8657eb2bb03c33ee10))
* **openclaw:** retain hearth in provider policy ([6b24e11](https://github.com/snfx-johaver/Athena/commit/6b24e11d652884f4aaf9b15087b1b31d3e0668c2))
* preserve delegated HEARTH tools [skip release] ([2012219](https://github.com/snfx-johaver/Athena/commit/20122192fd481ca1ed87f532cbb0cec68ab980e0)), closes [#764](https://github.com/snfx-johaver/Athena/issues/764)
* suppress private compose parser diagnostics ([bc9e543](https://github.com/snfx-johaver/Athena/commit/bc9e543569f578c6b8d3740e898ced7dc632a6a5))
* validate private model retirement inputs ([0b2d57c](https://github.com/snfx-johaver/Athena/commit/0b2d57c8929b98c741dc1398c72d7d845b089b4d))
* validate private model retirement inputs [skip release] ([ce7b21d](https://github.com/snfx-johaver/Athena/commit/ce7b21d9901a796efddb33a0bbc80d971e67ccd0)), closes [#771](https://github.com/snfx-johaver/Athena/issues/771)


### Documentation

* clarify Keeper cutover prerequisites ([0b423b1](https://github.com/snfx-johaver/Athena/commit/0b423b1e6f7cefd4b2f5cf984a58732d49f09d5a))
* **frost:** list local greeting module ([4a8f6db](https://github.com/snfx-johaver/Athena/commit/4a8f6db1d909b2ab72835c6c2a17af212b94913f))
* list Keeper embedding target ([dccb4c6](https://github.com/snfx-johaver/Athena/commit/dccb4c62a4d070bcce443b0571f7cfea4f024bae))
* list section comparison test ([a8a85dc](https://github.com/snfx-johaver/Athena/commit/a8a85dcacc15802e50dd817998da478cee372f74))


### Maintenance

* add isolated stock greeting hook repro [skip release] ([a5a578a](https://github.com/snfx-johaver/Athena/commit/a5a578a8d53de2c0db2dbebda0e60a9388e250d5))
* merge main into greeting repro ([a65e19f](https://github.com/snfx-johaver/Athena/commit/a65e19fcd4e4b9ba0391032ab23aa97c0b43f7c5))
* merge main into section comparison ([a5da250](https://github.com/snfx-johaver/Athena/commit/a5da2500351b4d276d8b0f41201db1af09db3c0d))
* merge origin/main ([655d3ab](https://github.com/snfx-johaver/Athena/commit/655d3ab56f80ed87a4a7ea8bd5676c79901a235b))
* merge origin/main into embedding route ([36ce888](https://github.com/snfx-johaver/Athena/commit/36ce88898c7df258fcf506e1d0d5d7b72a534a19))
* synchronize main into hearth branch ([64c1e1a](https://github.com/snfx-johaver/Athena/commit/64c1e1a651c64f90830dfa4f91dd9a21c5123b08))

## [5.122.0](https://github.com/snfx-johaver/Athena/compare/v5.121.6...v5.122.0) (2026-12-17)


### Added

* **frost-core:** enable no-model weather and clock ingress replies for frost-mind ([b01807d](https://github.com/snfx-johaver/Athena/commit/b01807d6c45712320c31545c0af7a9f54bbc5f22))
* **frost:** configure v4 native agent boundary ([5139b20](https://github.com/snfx-johaver/Athena/commit/5139b20d3c8e37a7133f51ec3e75749a82598677))
* **frost:** household fast path and 20 s foreground turn cap ([9babe47](https://github.com/snfx-johaver/Athena/commit/9babe473e417572822ca42b5f15753f9bdd02aec))
* **frost:** household fast path answers calendar reads and disambiguates media players ([aa44f6f](https://github.com/snfx-johaver/Athena/commit/aa44f6f56ca253036c715443e7a53358a3d098df))
* **frost:** persist turn lifecycle and prerecorded acknowledgement audio ([d704c4d](https://github.com/snfx-johaver/Athena/commit/d704c4deb64b72256199697baaefb0b8452094b8))
* **household:** configurable device alias map for fast path ([#624](https://github.com/snfx-johaver/Athena/issues/624)) ([53887c1](https://github.com/snfx-johaver/Athena/commit/53887c11532035da749a2227c109afa30fff16d5))
* **household:** support safe device and area aliases [skip release] ([826f91d](https://github.com/snfx-johaver/Athena/commit/826f91d0a11d84ff03b02baa7a41b90f57b610e7)), closes [#624](https://github.com/snfx-johaver/Athena/issues/624)
* **openclaw:** route social turns to tool-free 4b within mind ([378b45e](https://github.com/snfx-johaver/Athena/commit/378b45e60b556b4dfbbca3c40eb6fe2289f6cf56))
* **openclaw:** stage native voice fallback with failed qualification ([4361da6](https://github.com/snfx-johaver/Athena/commit/4361da6c096d0c071e6d88738f61fb9a33f65229))
* **openclaw:** stage safe v4 ingress policy and report selector blocker ([5cd4e8f](https://github.com/snfx-johaver/Athena/commit/5cd4e8f1ffb5f2e432f950c6d96a9d49faf754e8))
* **release:** prepare v5.122.0 candidate ([acb7bfe](https://github.com/snfx-johaver/Athena/commit/acb7bfe936e3c789984760abd95dbd9952432ec5))
* **runtime:** add Frost v4 llama-server GPU runtime ([e8c26c0](https://github.com/snfx-johaver/Athena/commit/e8c26c02a971e1af23c0168ffdca6d0b41b1d7b9))
* **runtime:** support explicit truthful 8B voice selection ([49d0606](https://github.com/snfx-johaver/Athena/commit/49d06062e64df5c79f395e28d5e0bfa163644998))


### Fixed

* **agent-fabric:** release stale unreconciled native turns so input is not deadlocked ([55dca69](https://github.com/snfx-johaver/Athena/commit/55dca69eb492cff9726bdf11e008b2d5f33ca556))
* **boards:** publish the v5.122.0 automation boards under their current owners ([0515392](https://github.com/snfx-johaver/Athena/commit/0515392874989d2d7a3d882558589ce22960d26e))
* distinguish native hook identifiers ([411e9c9](https://github.com/snfx-johaver/Athena/commit/411e9c979af23488aa3cac3a810460682879cb3f))
* **fabric:** release native_continuation_* tasks on the next turn ([66786bc](https://github.com/snfx-johaver/Athena/commit/66786bc62786ec7b5d56d9f206bff5712c921d5e))
* **frost-core:** cap per-turn runtime at 90 s ([722be48](https://github.com/snfx-johaver/Athena/commit/722be48c19afffbca0711c7372f35c955d8905bf))
* **frost-core:** mirror main authority grants to frost-mind and baseline v4.1 test regressions ([aee427e](https://github.com/snfx-johaver/Athena/commit/aee427ebb9b236cb473105fb62ea6168116217ee))
* **frost:** accept receiptless hook-handled replies for live frost-mind chat ([70d07d8](https://github.com/snfx-johaver/Athena/commit/70d07d858e19129397aa8ddf951cc00252a8bbf5))
* **frost:** acknowledge native turns before admission waits ([2e07f3c](https://github.com/snfx-johaver/Athena/commit/2e07f3cf8695c62872797490a7e20604049d8a15))
* **frost:** align embedding context with provider ([c275ba2](https://github.com/snfx-johaver/Athena/commit/c275ba2420529fc47d80a0ad7adacab3afc1dff3))
* **frost:** answer weather and calendar questions with data, not a view acknowledgement ([2e2ef2e](https://github.com/snfx-johaver/Athena/commit/2e2ef2e4056e162e13f755f26f144efbc80e5ece))
* **frost:** expose native kv allocation logs ([7688292](https://github.com/snfx-johaver/Athena/commit/7688292996b38e7cb795e7720a3d243f57b61b47))
* **frost:** guard manual frontier model routing ([b1e2b49](https://github.com/snfx-johaver/Athena/commit/b1e2b49d3ff24f12fd43fc7a2e60db0c9b850f39))
* **frost:** guard manual frontier model routing [skip release] ([e5370a1](https://github.com/snfx-johaver/Athena/commit/e5370a1bb7c6f759c5ffd6854a3ff041c4f5a88b))
* **frost:** guard partial configuration drift [skip release] ([e394468](https://github.com/snfx-johaver/Athena/commit/e394468cc3de1e02a7c013b59bed4ec4fead2c51))
* **frost:** guard v4 configuration drift ([5bc101a](https://github.com/snfx-johaver/Athena/commit/5bc101a6609a82fbd125456133520c0b0ffac2d4))
* **frost:** household fast path matches named devices with extra words ([0e031b3](https://github.com/snfx-johaver/Athena/commit/0e031b373f5dbaf17a26ba104752c3c4bfcb13b7))
* **frost:** household fast path waits for HA service calls and answers idle media pauses ([22ba032](https://github.com/snfx-johaver/Athena/commit/22ba0321777621567a7edd3ecea3c0a7bc3dcaa6))
* **frost:** match ingress templates despite appended working context ([1eeea4e](https://github.com/snfx-johaver/Athena/commit/1eeea4e87a5eaffca875f19e4d9a168b5c9351e3))
* **frost:** prepare bounded 4b runtime recovery ([f5b3415](https://github.com/snfx-johaver/Athena/commit/f5b3415181791a453c5e8b922f4b7a43e35559c1))
* **frost:** preserve legacy recall and local utility ([516b27e](https://github.com/snfx-johaver/Athena/commit/516b27e03782513be662b17c6fd8db90d4a33c55))
* **frost:** register native runs for per-call admission ([2739fa1](https://github.com/snfx-johaver/Athena/commit/2739fa1de7386d55d9b3cbd2c6c7c6f23f5a5936))
* **frost:** settings-driven Dutch area aliases and tag-tolerant ingress templates ([a098fdc](https://github.com/snfx-johaver/Athena/commit/a098fdcca7e55b3aa576baeff2acd12519ee3e73))
* **frost:** thinking off for persona agents, direct HEARTH delegation, release test ([8bc8cd1](https://github.com/snfx-johaver/Athena/commit/8bc8cd11c3bf6644744d6c8e2362e59933746679))
* handle Graph events in calendar fast path ([345e4b3](https://github.com/snfx-johaver/Athena/commit/345e4b3d2e83f60274b4ada4a5aa6e1dba8b3c73))
* handle punctuation after weather tags ([0b16bfb](https://github.com/snfx-johaver/Athena/commit/0b16bfbd788a9e9c0e881fe9de565e2418d1a915))
* handle punctuation after weather tags [skip release] ([bdce288](https://github.com/snfx-johaver/Athena/commit/bdce2883e46a988a842a97463e5f45a8f5b1a803))
* **household:** check all alias prefixes for trailing area words ([#624](https://github.com/snfx-johaver/Athena/issues/624)) ([ef7d0f9](https://github.com/snfx-johaver/Athena/commit/ef7d0f94f0dcddeaa891baa033bb4843e503bc35))
* **household:** fail closed on device alias conflicts and non-exact matches ([#624](https://github.com/snfx-johaver/Athena/issues/624)) ([ad150d9](https://github.com/snfx-johaver/Athena/commit/ad150d9d5e4ce952bad1488f32e9215533638dd0))
* **household:** match multiword area aliases by longest whole-word phrase ([#624](https://github.com/snfx-johaver/Athena/issues/624)) ([a3ec1ee](https://github.com/snfx-johaver/Athena/commit/a3ec1eef65a968472c5ae84ef1bdb3661c85fb90))
* **household:** require full spoken area to match configured alias ([#624](https://github.com/snfx-johaver/Athena/issues/624)) ([5cbdc2e](https://github.com/snfx-johaver/Athena/commit/5cbdc2e444853619e3ef06021c83dd03f6f15edb))
* **openclaw:** instrument greeting hooks and align fixtures ([f1ba2bb](https://github.com/snfx-johaver/Athena/commit/f1ba2bba480503c0098b98d727a7d6918126e274))
* **openclaw:** isolate candidate mind workspace ([ea49b95](https://github.com/snfx-johaver/Athena/commit/ea49b95e66db07ec8004fd19f11727d1b46d95e3))
* **openclaw:** isolate renamed mind agent database ([6146883](https://github.com/snfx-johaver/Athena/commit/61468838c2381f363b388a20a350c2f15cfb4f4c))
* **openclaw:** keep local provider auth and timeout in v4 config ([fa21d0e](https://github.com/snfx-johaver/Athena/commit/fa21d0e0167032a973b356b6058b205a56bb3aab))
* **openclaw:** minimize recovery voice and simplify admission ([34debb5](https://github.com/snfx-johaver/Athena/commit/34debb5bce5448a1d37a42d39d4ecfb0f739e75c))
* **openclaw:** preserve existing system agent ([958501a](https://github.com/snfx-johaver/Athena/commit/958501a77f6139a62e2b4b4175c29309f5e858f1))
* **openclaw:** preserve legacy job routing in v5.122.0 ([b80f0f3](https://github.com/snfx-johaver/Athena/commit/b80f0f3a4d1d0156b6eaf1fdcd14881f4dcd558a))
* **openclaw:** remove custom model admission path ([1ea98a6](https://github.com/snfx-johaver/Athena/commit/1ea98a6dbb1bd3f56af0452512a190f9550efc55))
* **openclaw:** retain original turns through stock child completion ([32ac117](https://github.com/snfx-johaver/Athena/commit/32ac117961fd8b81e083c49e2a303f1b53480985))
* **openclaw:** separate grounded time routing from tool fidelity ([59084a6](https://github.com/snfx-johaver/Athena/commit/59084a6e0a44e4ec094478cd28818c80b59b92a8))
* project Graph events in calendar fast path [skip release] ([c20d7de](https://github.com/snfx-johaver/Athena/commit/c20d7de81000161e4dedf81a4d64866f86a1bd9b))
* **public:** bump app.js and boardProducts.js cache versions ([fb49463](https://github.com/snfx-johaver/Athena/commit/fb4946344b3d990453a8d417d0fe6dc6daad2514))
* reconcile rebase onto 5.121.6 (envoy import, model-source gate, cache keys, warmer test) ([0345ca7](https://github.com/snfx-johaver/Athena/commit/0345ca78dcea3a64421c512f4a35063c4898af8b))
* **release:** restore v5.121.6 version baseline ([8edad91](https://github.com/snfx-johaver/Athena/commit/8edad9171c7f8d1995f2acf60fa82cee90b331ac))
* **release:** restore v5.121.6 version baseline [skip release] ([43c9755](https://github.com/snfx-johaver/Athena/commit/43c9755d8168d36835f9a4559229c3918330e316))
* restore resolveNativeLocalModel dropped in rebase ([9fc0eb3](https://github.com/snfx-johaver/Athena/commit/9fc0eb36a24fe0c6e7b4cee309e6c84e37e7ea48))
* retain local model for frost greetings ([8158ac1](https://github.com/snfx-johaver/Athena/commit/8158ac16b540062ee470a5ee567560fb6da81228))
* **runtime:** preserve license and exact model load settings ([67881cf](https://github.com/snfx-johaver/Athena/commit/67881cfede454395d10c372802aabc076f052223))
* **tests:** align guidance-sync and frost-rebuild with v4 native target ([ce47cde](https://github.com/snfx-johaver/Athena/commit/ce47cde09a8ef54f623c7d0baf138bc8c4f34cae))
* **tests:** align regression fixtures with llama-server ([3d5a1ae](https://github.com/snfx-johaver/Athena/commit/3d5a1aeb1d430d3e824d0a5e343d67b5bad7d138))
* **tests:** align STT, model-route and capability-scope tests with v5.122.0 ([6bb92c2](https://github.com/snfx-johaver/Athena/commit/6bb92c2d403cf38ba5c6d8218055231875d542ce))
* **tests:** give wake greet fixtures the timing and end hooks speak() now calls ([0ab2fde](https://github.com/snfx-johaver/Athena/commit/0ab2fde2b6bdb76c55895e43ec576ee0d5a44194))
* **tests:** rebind native task fixtures to frost-mind live-chat sessions ([c62a49b](https://github.com/snfx-johaver/Athena/commit/c62a49bb2674468d8c8424da80da2d7040b08d1e))
* **tests:** restore stale-actions schema and readme layout coverage ([e3c2de0](https://github.com/snfx-johaver/Athena/commit/e3c2de0fba60ad0bd2ba0fcd685ffc489fa216d2))
* **ui:** restore Overview external-role filter and align widget tests ([c7d6fc1](https://github.com/snfx-johaver/Athena/commit/c7d6fc17e2673fda843e6d3bce5bee14424b7096))
* **voice:** preserve detected Dutch and English for XTTS ([33587f7](https://github.com/snfx-johaver/Athena/commit/33587f7afce28ae0b656cd7737df47a97c2cb4ab))


### Changed

* **frost:** bind chat and voice to native frost-voice ([29f9ea7](https://github.com/snfx-johaver/Athena/commit/29f9ea7cb4387b5b4a7e173727d23fa71108a414))


### Documentation

* **frost:** document candidate 600ms window and S7 telemetry ([5d1d208](https://github.com/snfx-johaver/Athena/commit/5d1d208f17ce8130ff38a29454cd2a7e40bb2ca1))


### Maintenance

* remove integrated frost-models runtime that conflicts with stock llama containers ([ef00024](https://github.com/snfx-johaver/Athena/commit/ef000248bae9f2446c2afd1c5df4fe4c4e15f89e))
* retain upstream branch history ([9f83ae2](https://github.com/snfx-johaver/Athena/commit/9f83ae2e9c477e8fe71b143660d31d81b56915a0))

## [5.121.6](https://github.com/snfx-johaver/Athena/compare/v5.121.5...v5.121.6) (2026-12-16)


### Fixed

* **tests:** align regression fixtures with llama-server ([f8b6a72](https://github.com/snfx-johaver/Athena/commit/f8b6a72d19f1bb06ba6c939143fbd149693a180a))
* **tts:** test speech routing without inference-endpoint fallback ([d9d1e11](https://github.com/snfx-johaver/Athena/commit/d9d1e111156e2bbea6f161d57f90656067afc732))

## [5.121.5](https://github.com/snfx-johaver/Athena/compare/v5.121.4...v5.121.5) (2026-12-14)


### Fixed

* **docs:** list activity signal regression test ([c9eb934](https://github.com/snfx-johaver/Athena/commit/c9eb93481b0d60f7ad4971970c74045c21904e72))
* **frost:** isolate read-only activity signal fallback ([eb6828f](https://github.com/snfx-johaver/Athena/commit/eb6828facc782d00c9d6e5f236846295d2a948b3))

## [5.121.4](https://github.com/snfx-johaver/Athena/compare/v5.121.3...v5.121.4) (2026-12-14)


### Performance

* compact HEARTH presentation guidance ([#744](https://github.com/snfx-johaver/Athena/issues/744)) ([a48ad02](https://github.com/snfx-johaver/Athena/commit/a48ad02922fd1415de1769e7a440fb6b35a2cf8c))

## [5.121.3](https://github.com/snfx-johaver/Athena/compare/v5.121.2...v5.121.3) (2026-12-14)


### Fixed

* **voice:** bind wake to the loaded native session ([91ecabc](https://github.com/snfx-johaver/Athena/commit/91ecabc917e128ef65960d753b685456557bf760))

## [5.121.2](https://github.com/snfx-johaver/Athena/compare/v5.121.1...v5.121.2) (2026-12-14)


### Fixed

* **voice:** invalidate cached Release A browser modules ([038300d](https://github.com/snfx-johaver/Athena/commit/038300df4ffc4c22beaa6a8c722cb0c01a6697d7))

## [5.121.1](https://github.com/snfx-johaver/Athena/compare/v5.121.0...v5.121.1) (2026-12-13)


### Fixed

* format HEARTH clock with local offset ([b4e501f](https://github.com/snfx-johaver/Athena/commit/b4e501fcfb8bba29caab014ef4bb14e763963941))
* **frost:** start fresh conversations with natural wake briefings ([8ef3dea](https://github.com/snfx-johaver/Athena/commit/8ef3dea6747d33829eaedff55b2468ff884c5923))
* **hearth:** include configured grid standing costs ([9b42cae](https://github.com/snfx-johaver/Athena/commit/9b42cae385c5d076f6989d5169090a91fd8325cb))
* **hearth:** read recorder statistics unit metadata ([2263d89](https://github.com/snfx-johaver/Athena/commit/2263d8998d93809af5be96e28b2fcf96865147df))
* **voice:** preserve background brief sentences ([5e30b91](https://github.com/snfx-johaver/Athena/commit/5e30b912d9e7d066cedccfb2701802613f0c5608))
* **voice:** speak background task answers ([704842d](https://github.com/snfx-johaver/Athena/commit/704842df1d0440ef6bc23111ea6403b7a22d98cb))


### Documentation

* **frost:** describe wake briefing and session behavior ([fa9fa45](https://github.com/snfx-johaver/Athena/commit/fa9fa45f50dd84b898009b3793322b54b544e2ed))

## [5.121.0](https://github.com/snfx-johaver/Athena/compare/v5.120.1...v5.121.0) (2026-12-13)


### Added

* add opt-in HEARTH turn clock context ([6b91fc6](https://github.com/snfx-johaver/Athena/commit/6b91fc66f3ab5ae07a5252c7468bdff86c9f27ac))
* **hearth:** read Home Assistant energy statistics [skip release] ([fbc93b9](https://github.com/snfx-johaver/Athena/commit/fbc93b9b08249a8bb92eff134aa0866e459eb5aa))
* **voice:** combine energy tooling and voice corrections ([7a2d377](https://github.com/snfx-johaver/Athena/commit/7a2d3777035bbe2dbda05a1a176fbf95a4922f3c))


### Fixed

* allow scoped credentials for model warmer ([89f5d7e](https://github.com/snfx-johaver/Athena/commit/89f5d7e54979c156b9834b84267148c0ba0f2dc6))
* append HEARTH clock context ([1c2fd6c](https://github.com/snfx-johaver/Athena/commit/1c2fd6c1db3088c7131ce48fe4a641615b724a58))
* **tts:** abort truncated upstream audio transfers ([e742ca1](https://github.com/snfx-johaver/Athena/commit/e742ca1907b851bdcb02ffd6ae9f513e899f2770))
* **voice:** preserve complete TTS responses and transfer errors ([f6d4e89](https://github.com/snfx-johaver/Athena/commit/f6d4e8937d43739f06936b5578934dc92896349d))
* **voice:** stream complete XTTS WAV chunks ([c722fe1](https://github.com/snfx-johaver/Athena/commit/c722fe15c789753eb119835ddd57fcfe723e1364))

## [5.120.1](https://github.com/snfx-johaver/Athena/compare/v5.120.0...v5.120.1) (2026-12-13)


### Fixed

* **updates:** support separate restore database role ([#741](https://github.com/snfx-johaver/Athena/issues/741)) ([312c194](https://github.com/snfx-johaver/Athena/commit/312c1942f4cc409ddef7986b0b9314d6ace5da5c))

## [5.120.0](https://github.com/snfx-johaver/Athena/compare/v5.119.3...v5.120.0) (2026-12-13)


### Added

* **frost:** add read-only NEXUS task snapshots ([#742](https://github.com/snfx-johaver/Athena/issues/742)) ([3e288ad](https://github.com/snfx-johaver/Athena/commit/3e288ad8657a82449746ded77e823e45d71ce4f1))

## [5.119.3](https://github.com/snfx-johaver/Athena/compare/v5.119.2...v5.119.3) (2026-12-13)


### Fixed

* **agents:** reserve scoped diagnostic handoff budgets [skip release] ([35974a4](https://github.com/snfx-johaver/Athena/commit/35974a412baed0932c476fb9cc31e15169fab395))
* **ai:** read authorized native warmer configuration [skip release] ([5205ff7](https://github.com/snfx-johaver/Athena/commit/5205ff7b4c93625d3208933cfff2e737ec3f9d2b)), closes [#624](https://github.com/snfx-johaver/Athena/issues/624)
* **chat:** keep handoffs local and speak their answers [skip release] ([a3f4355](https://github.com/snfx-johaver/Athena/commit/a3f4355a71796c9f62884bcdbdd6cf383f53605d))

## [5.119.2](https://github.com/snfx-johaver/Athena/compare/v5.119.1...v5.119.2) (2026-12-12)


### Fixed

* **chat:** reconcile bound native terminal observations ([c51d542](https://github.com/snfx-johaver/Athena/commit/c51d542c1963afb0e3fa4356b59fd1c6677871f6))

## [5.119.1](https://github.com/snfx-johaver/Athena/compare/v5.119.0...v5.119.1) (2026-12-12)


### Fixed

* **echo:** expose bounded native tools directly ([#735](https://github.com/snfx-johaver/Athena/issues/735)) ([3ce7939](https://github.com/snfx-johaver/Athena/commit/3ce793965e3d2dad25961b7abee90b23e4793f57))

## [5.119.0](https://github.com/snfx-johaver/Athena/compare/v5.118.2...v5.119.0) (2026-12-12)


### Added

* **hearth:** add guarded native Assist wrapper [HELD] ([#734](https://github.com/snfx-johaver/Athena/issues/734)) ([b87880c](https://github.com/snfx-johaver/Athena/commit/b87880ca4a4d050944ec78b7b5f9c25f887a8052))

## [5.118.2](https://github.com/snfx-johaver/Athena/compare/v5.118.1...v5.118.2) (2026-12-12)


### Fixed

* **wake:** leave playback scheduler margin ([#733](https://github.com/snfx-johaver/Athena/issues/733)) ([465135a](https://github.com/snfx-johaver/Athena/commit/465135a2648559fb41e77147e39b4a1d9f0917aa))

## [5.118.1](https://github.com/snfx-johaver/Athena/compare/v5.118.0...v5.118.1) (2026-12-12)


### Fixed

* **chat:** bind native handoff and final reports ([#732](https://github.com/snfx-johaver/Athena/issues/732)) ([8b4ec14](https://github.com/snfx-johaver/Athena/commit/8b4ec14d40ee1a98ff2701776ff503233a986c57))

## [5.118.0](https://github.com/snfx-johaver/Athena/compare/v5.117.2...v5.118.0) (2026-12-12)


### Added

* **echo:** bind GRID-only session to native invocation [skip release] ([8181a32](https://github.com/snfx-johaver/Athena/commit/8181a32d4b0aaea25ca84b68dc8c78648868f4f7))
* **publisher:** add native validation-only board checks ([#727](https://github.com/snfx-johaver/Athena/issues/727)) ([e5f84aa](https://github.com/snfx-johaver/Athena/commit/e5f84aaef6db8d7f65eb1f5643dc5dc8b77d5bde))


### Fixed

* **release:** support guarded deferred release recovery ([#730](https://github.com/snfx-johaver/Athena/issues/730)) ([8a45bdd](https://github.com/snfx-johaver/Athena/commit/8a45bdd34980e7a76dd97aefe183dfa177f6d9a9))


### Documentation

* **echo:** document GRID service-session module ([6f00cb4](https://github.com/snfx-johaver/Athena/commit/6f00cb4a12813b825ccbd7459d7cb58f70bcc05c))

## [5.117.2](https://github.com/snfx-johaver/Athena/compare/v5.117.1...v5.117.2) (2026-12-12)


### Fixed

* cap assembled wake briefing items ([4dbf102](https://github.com/snfx-johaver/Athena/commit/4dbf102bf3dfd082b3720cb903ed394c85700f7b))
* correlate wake greeting and synthesis logs ([8c5794b](https://github.com/snfx-johaver/Athena/commit/8c5794b79ab5b2b3b493b9302b06b0e818de5baa))


### Documentation

* remove garage-specific guidance ([a275e55](https://github.com/snfx-johaver/Athena/commit/a275e55dcb70777cd310b51cdb94821b0502194e))

## [5.117.1](https://github.com/snfx-johaver/Athena/compare/v5.117.0...v5.117.1) (2026-12-12)


### Fixed

* align generated persona guidance with target ([e8c9657](https://github.com/snfx-johaver/Athena/commit/e8c9657352ecfceded4545544da31fc11b71b1eb))


### Documentation

* align native persona agent guidance ([5fe8d28](https://github.com/snfx-johaver/Athena/commit/5fe8d283c384819b60a6d5832c07a5331d186bee))
* **hearth:** clarify lock and alarm confirmation ([0e57c8a](https://github.com/snfx-johaver/Athena/commit/0e57c8a9657d92769464628b3102e4cd80bde295))
* specify lock and alarm approval boundary ([60eb9b2](https://github.com/snfx-johaver/Athena/commit/60eb9b2b3f25b25193cf210caf36e941cd03bdfd))

## [5.117.0](https://github.com/snfx-johaver/Athena/compare/v5.116.4...v5.117.0) (2026-12-12)


### Added

* **frost:** queue bounded ECHO findings for GRID ([#720](https://github.com/snfx-johaver/Athena/issues/720)) ([79c945e](https://github.com/snfx-johaver/Athena/commit/79c945ebd98cc65be1c3360ad5e50ec58ba6c7d8)), closes [#624](https://github.com/snfx-johaver/Athena/issues/624)


### Fixed

* **frost:** integrate Agent queue and durable Chat handoff ([#716](https://github.com/snfx-johaver/Athena/issues/716)) ([5777ea9](https://github.com/snfx-johaver/Athena/commit/5777ea9353ae2e343a1fa1cf301adb1b132b17fb)), closes [#624](https://github.com/snfx-johaver/Athena/issues/624)


### Documentation

* list GRID findings queue in repository tree ([#721](https://github.com/snfx-johaver/Athena/issues/721)) ([1a8c9ca](https://github.com/snfx-johaver/Athena/commit/1a8c9cab0e9dde2a2e93d997b6d2ca01c433aecb)), closes [#624](https://github.com/snfx-johaver/Athena/issues/624)

## [5.116.4](https://github.com/snfx-johaver/Athena/compare/v5.116.3...v5.116.4) (2026-12-12)


### Fixed

* **frost:** deliver bounded wake briefings without speech ([#713](https://github.com/snfx-johaver/Athena/issues/713)) ([57c97dd](https://github.com/snfx-johaver/Athena/commit/57c97dd459131f81f83eb01f89ceb1907d8d95b3))
* **test:** correct Wake release fixtures ([#715](https://github.com/snfx-johaver/Athena/issues/715)) ([581aa2c](https://github.com/snfx-johaver/Athena/commit/581aa2c2d36789806cc3a488a962e8dc32a2b5a5))
* **test:** preserve wake generation in metric guard ([#714](https://github.com/snfx-johaver/Athena/issues/714)) ([b42cc5a](https://github.com/snfx-johaver/Athena/commit/b42cc5a38acacdfec5e18407ea359e2e1ed30181))

## [5.116.3](https://github.com/snfx-johaver/Athena/compare/v5.116.2...v5.116.3) (2026-12-12)


### Documentation

* clarify FORGE Deliver PR tracking ([#712](https://github.com/snfx-johaver/Athena/issues/712)) ([aed9de0](https://github.com/snfx-johaver/Athena/commit/aed9de0fbf3f3e418f4c7b3ddf0c1e1f4fd6f665))

## [5.116.2](https://github.com/snfx-johaver/Athena/compare/v5.116.1...v5.116.2) (2026-12-11)


### Documentation

* **frost:** align native guidance with mode boundaries ([0966949](https://github.com/snfx-johaver/Athena/commit/09669492b109322e40133f5f40124d8fdbde5755)), closes [#624](https://github.com/snfx-johaver/Athena/issues/624)

## [5.116.1](https://github.com/snfx-johaver/Athena/compare/v5.116.0...v5.116.1) (2026-12-11)


### Fixed

* **frost:** integrate wake and queued model fixes ([6c2382d](https://github.com/snfx-johaver/Athena/commit/6c2382d8898f06acc074e97cf0dad37fdc283200))

## [5.116.0](https://github.com/snfx-johaver/Athena/compare/v5.115.0...v5.116.0) (2026-12-11)


### Added

* **agent:** queue configured local native turns ([#703](https://github.com/snfx-johaver/Athena/issues/703)) ([90ba677](https://github.com/snfx-johaver/Athena/commit/90ba677c86f8ea376ecdd3c879277326be7f5f30))
* **chat:** add bounded Chat profile and Keeper recall ([#697](https://github.com/snfx-johaver/Athena/issues/697)) ([bf66776](https://github.com/snfx-johaver/Athena/commit/bf66776c4affd0610bd046ead0014bc79e9e1fd5))
* **frost:** make ECHO a passive voice monitor ([#698](https://github.com/snfx-johaver/Athena/issues/698)) ([cbb18ea](https://github.com/snfx-johaver/Athena/commit/cbb18ea4ab703afebcd284f5b2d9b3efea70bd79))


### Fixed

* **frost:** decouple board targets from schedules ([2c89f2b](https://github.com/snfx-johaver/Athena/commit/2c89f2b5e95a6fc1e88a96ced94ea7de2a6b6586))
* **wake:** preserve sources in capped wake briefing ([#700](https://github.com/snfx-johaver/Athena/issues/700)) ([97d6812](https://github.com/snfx-johaver/Athena/commit/97d6812c4caf39103a4fb958720192d247c2d7a1))


### Documentation

* **frost:** list passive ECHO monitor test ([#706](https://github.com/snfx-johaver/Athena/issues/706)) ([85fdde9](https://github.com/snfx-johaver/Athena/commit/85fdde99e2bcb3676cdd9c7f8303d3016ee94d13))

## [5.115.0](https://github.com/snfx-johaver/Athena/compare/v5.114.10...v5.115.0) (2026-12-11)


### Added

* **agent:** add slice 4 Agent profile ([#693](https://github.com/snfx-johaver/Athena/issues/693)) ([c6f8f56](https://github.com/snfx-johaver/Athena/commit/c6f8f565d57e30483efd935b8b50521cdcfb2d1c))
* **forge:** stream code delivery to pull requests ([#694](https://github.com/snfx-johaver/Athena/issues/694)) ([9bab6ae](https://github.com/snfx-johaver/Athena/commit/9bab6aea4177d5d0123a7ff1c9d14b76ba6cbe63))
* **wake:** add briefing-first and greeting-follow-up behavior ([#695](https://github.com/snfx-johaver/Athena/issues/695)) ([24142d8](https://github.com/snfx-johaver/Athena/commit/24142d8739fda60d784a301fd4ba0d4793fe4862))


### Fixed

* **frost:** keep runtime guidance within limit ([#699](https://github.com/snfx-johaver/Athena/issues/699)) ([01f73ba](https://github.com/snfx-johaver/Athena/commit/01f73baeb3826c2042ff75671f5618dc6037c239))
* **site:** avoid unsolicited permission prompts ([#692](https://github.com/snfx-johaver/Athena/issues/692)) ([cb70d28](https://github.com/snfx-johaver/Athena/commit/cb70d28a6cfeae033855474e4e0c79b51a57e95b))


### Documentation

* **frost:** bind closeout and mode behavior ([#696](https://github.com/snfx-johaver/Athena/issues/696)) ([796222d](https://github.com/snfx-johaver/Athena/commit/796222d3855bf0455c7f58b901bad352c39cfa0f))

## [5.114.10](https://github.com/snfx-johaver/Athena/compare/v5.114.9...v5.114.10) (2026-12-11)


### Fixed

* **keeper:** reconcile closed zero-lease runs ([#687](https://github.com/snfx-johaver/Athena/issues/687)) ([21b1219](https://github.com/snfx-johaver/Athena/commit/21b1219d081dbe83990df047c646475ce316d52b))

## [5.114.9](https://github.com/snfx-johaver/Athena/compare/v5.114.8...v5.114.9) (2026-12-11)


### Fixed

* **voice:** expose configured weather to native answers ([4c04064](https://github.com/snfx-johaver/Athena/commit/4c04064edd0a5666cdf8afde4bb4d7c7b495b4e4))

## [5.114.8](https://github.com/snfx-johaver/Athena/compare/v5.114.7...v5.114.8) (2026-12-11)

## [5.114.7](https://github.com/snfx-johaver/Athena/compare/v5.114.6...v5.114.7) (2026-12-11)


### Fixed

* **voice:** restore wake GitHub counts and weather answers ([#685](https://github.com/snfx-johaver/Athena/issues/685)) ([19f1d14](https://github.com/snfx-johaver/Athena/commit/19f1d1414320d85dd788af89897729820e5f495d))

## [5.114.6](https://github.com/snfx-johaver/Athena/compare/v5.114.5...v5.114.6) (2026-12-11)


### Fixed

* **keeper:** project UniFi topology joins ([#684](https://github.com/snfx-johaver/Athena/issues/684)) ([5c88298](https://github.com/snfx-johaver/Athena/commit/5c882980b30d289a0d78a52f24a103f1494ee612))

## [5.114.5](https://github.com/snfx-johaver/Athena/compare/v5.114.4...v5.114.5) (2026-12-11)


### Documentation

* add shared session working rules ([#683](https://github.com/snfx-johaver/Athena/issues/683)) ([7f8d1be](https://github.com/snfx-johaver/Athena/commit/7f8d1be7e2bfea9ff5fc66d03194acfc0858c30a))

## [5.114.4](https://github.com/snfx-johaver/Athena/compare/v5.114.3...v5.114.4) (2026-12-11)


### Fixed

* **ci:** bump Frost module cache keys ([8ccf67b](https://github.com/snfx-johaver/Athena/commit/8ccf67b9bb5c009458499d1f92b3f6acbb522dda))
* **voice:** raise recorder max window to 30s ([d40a7f9](https://github.com/snfx-johaver/Athena/commit/d40a7f95808737ac6ed82a24b52bc936efa65d79))

## [5.114.3](https://github.com/snfx-johaver/Athena/compare/v5.114.2...v5.114.3) (2026-12-11)


### Fixed

* **voice:** build wake briefings from live communication sources ([#680](https://github.com/snfx-johaver/Athena/issues/680)) ([e325e04](https://github.com/snfx-johaver/Athena/commit/e325e04cea67e39441a7e195c359ea4044b7f353))


### Documentation

* list live wake communication helper ([#681](https://github.com/snfx-johaver/Athena/issues/681)) ([6f0bdf8](https://github.com/snfx-johaver/Athena/commit/6f0bdf874dc61399408b594456e5732493ee3ad0))

## [5.114.2](https://github.com/snfx-johaver/Athena/compare/v5.114.1...v5.114.2) (2026-12-11)


### Fixed

* **voice:** require accepted spawn evidence for final recovery ([#678](https://github.com/snfx-johaver/Athena/issues/678)) ([c0ad0f3](https://github.com/snfx-johaver/Athena/commit/c0ad0f3a34b78b9440b237e4aa1d785660d07e5b))
* **voice:** select bound final replies after native delegation ([#677](https://github.com/snfx-johaver/Athena/issues/677)) ([37abf20](https://github.com/snfx-johaver/Athena/commit/37abf2075ea8fccbc2ae366102f5bceb3d479910))

## [5.114.1](https://github.com/snfx-johaver/Athena/compare/v5.114.0...v5.114.1) (2026-12-11)


### Fixed

* **frost:** distinguish rejected echo receipt transport ([#672](https://github.com/snfx-johaver/Athena/issues/672)) ([7f2d68e](https://github.com/snfx-johaver/Athena/commit/7f2d68e1d5e7a86ea51687f3311e96c03bcd598a))

## [5.114.0](https://github.com/snfx-johaver/Athena/compare/v5.113.0...v5.114.0) (2026-12-10)


### Added

* **keeper:** persist source-backed unifi site topology edges ([28aca5c](https://github.com/snfx-johaver/Athena/commit/28aca5c9addd0b4254e1c6ca628b7ae06e10b561))


### Fixed

* **keeper-native:** pin graph and projection timeouts in source ([68bfdac](https://github.com/snfx-johaver/Athena/commit/68bfdac5f39de8a5f0d01e9ab0edc0acbaf12fe3))


### Maintenance

* **repo:** remove superseded artifacts ([#676](https://github.com/snfx-johaver/Athena/issues/676)) ([b881408](https://github.com/snfx-johaver/Athena/commit/b881408ef02e7b931dce31d204e68a05f9c1c021))

## [5.113.0](https://github.com/snfx-johaver/Athena/compare/v5.112.2...v5.113.0) (2026-12-10)


### Added

* **frost:** gate research answers on fetched Source line ([#673](https://github.com/snfx-johaver/Athena/issues/673)) ([eba74f3](https://github.com/snfx-johaver/Athena/commit/eba74f320f9d5d7feb9ac098d0e824556f599615))


### Documentation

* **readme:** document research source gate ([#674](https://github.com/snfx-johaver/Athena/issues/674)) ([fa67af1](https://github.com/snfx-johaver/Athena/commit/fa67af1927388d601a5101a9261860a11526eb0d))

## [5.112.2](https://github.com/snfx-johaver/Athena/compare/v5.112.1...v5.112.2) (2026-12-10)


### Fixed

* **site:** update camera widget recovery guidance ([#671](https://github.com/snfx-johaver/Athena/issues/671)) ([4ce1489](https://github.com/snfx-johaver/Athena/commit/4ce148933b91644e73b44046ad389a75b6c08569))

## [5.112.1](https://github.com/snfx-johaver/Athena/compare/v5.112.0...v5.112.1) (2026-12-10)


### Fixed

* **guidance:** web_search takes only a query ([#667](https://github.com/snfx-johaver/Athena/issues/667)) ([da41ea7](https://github.com/snfx-johaver/Athena/commit/da41ea7bda874ebd7b8fa22173c40779fdf754d8))

## [5.112.0](https://github.com/snfx-johaver/Athena/compare/v5.111.3...v5.112.0) (2026-12-10)


### Added

* **site:** root permission prompts, car wording, wrapping nav, drop Cameras header button ([1504eed](https://github.com/snfx-johaver/Athena/commit/1504eed8bb7cef3d3786baf46d478ceb1f46c19f))
* **ui:** root permissions, car terminology, wrapping menu, drop Cameras header button ([efb88b6](https://github.com/snfx-johaver/Athena/commit/efb88b6447abbb4b916ea1587c951d066727a9e6))


### Fixed

* **frost:** scope command host selection by section ([2e0f88f](https://github.com/snfx-johaver/Athena/commit/2e0f88f35e625749789dbed8383beae3911ab6f3))
* **keeper:** guard recovery of expired discovery timeouts ([f91764a](https://github.com/snfx-johaver/Athena/commit/f91764aa15315859fae4ef60222a1c58ed3b7d96))
* **keeper:** identify discovery rollback callsites ([7b714db](https://github.com/snfx-johaver/Athena/commit/7b714db0a611eb412c15e30211d3c5ee59242806))
* **voice:** expose bounded GitHub briefing reads ([455c9c1](https://github.com/snfx-johaver/Athena/commit/455c9c19008ee6a5c3dd82cdb28967a3199eb2f8))


### Documentation

* list site UI regression test ([84aa8a0](https://github.com/snfx-johaver/Athena/commit/84aa8a0d2c61a4ff0cbdb0a1bbce3ffd6bc2093b))


### Maintenance

* **assets:** bump app cache version for scope fix ([2184e24](https://github.com/snfx-johaver/Athena/commit/2184e24aa27c672a3a9160fa6ac7e303508c6931))

## [5.111.3](https://github.com/snfx-johaver/Athena/compare/v5.111.2...v5.111.3) (2026-12-10)


### Fixed

* **test:** enforce edge-only acceptance browser ([#665](https://github.com/snfx-johaver/Athena/issues/665)) ([f350a25](https://github.com/snfx-johaver/Athena/commit/f350a251d2c2b55532129846f628f39b5874db0a))

## [5.111.2](https://github.com/snfx-johaver/Athena/compare/v5.111.1...v5.111.2) (2026-12-10)


### Fixed

* **voice:** speak completions and wake ack promptly ([#664](https://github.com/snfx-johaver/Athena/issues/664)) ([640caa8](https://github.com/snfx-johaver/Athena/commit/640caa8af09210d847ff9e3dd8daeceb833aa6b5))

## [5.111.1](https://github.com/snfx-johaver/Athena/compare/v5.111.0...v5.111.1) (2026-12-10)


### Fixed

* **agent:** preserve bound identity for task sessions ([8057eed](https://github.com/snfx-johaver/Athena/commit/8057eedce0955f3d12a2f59298fdcd6d1e8e9ca0))
* **agent:** preserve bound identity for task sessions [skip release] ([22fdffd](https://github.com/snfx-johaver/Athena/commit/22fdffdb6e124bc880db69f8d842c363d36fa913))
* **curator:** distinguish Profilarr reachability [skip release] ([0b42228](https://github.com/snfx-johaver/Athena/commit/0b42228c4bc058b0602df62f5e5a05c35e9dd82a))
* **curator:** release Profilarr root response ([9ad76cf](https://github.com/snfx-johaver/Athena/commit/9ad76cf29f5cb5b59a6b81e04d82ba6a098b969b))
* **curator:** report incomplete Profilarr evidence ([afe5e1b](https://github.com/snfx-johaver/Athena/commit/afe5e1b546ca736dbc4b785ea31013c793646a92))
* **curator:** treat Profilarr root responses as reachable ([8d70f7b](https://github.com/snfx-johaver/Athena/commit/8d70f7bc2a4385f03166d722a6fa0e3da911be6e))
* **frost:** acknowledge requests and ground native web research ([#653](https://github.com/snfx-johaver/Athena/issues/653)) ([1f29e7d](https://github.com/snfx-johaver/Athena/commit/1f29e7d57792c86b74057dd697812e007c9cf80a))
* **frost:** bound wake briefing body reads ([68af4eb](https://github.com/snfx-johaver/Athena/commit/68af4ebe30d3091c11b1e55c5d8db1f1c0f98e52))
* **frost:** restore wake briefing fetch ([2b84160](https://github.com/snfx-johaver/Athena/commit/2b841604a7eac79a8c856aba0c5600e05b004c6b))
* **keeper:** expose bounded bidirectional dependency reads ([#655](https://github.com/snfx-johaver/Athena/issues/655)) ([7bd4e1d](https://github.com/snfx-johaver/Athena/commit/7bd4e1d223c6123515994c3f7785ed07aa0b5f76))
* **test:** align native guidance assertions ([e0f975c](https://github.com/snfx-johaver/Athena/commit/e0f975ca170b79efbe0f381791cd6b999f6611f3))

## [5.111.0](https://github.com/snfx-johaver/Athena/compare/v5.110.1...v5.111.0) (2026-12-10)


### Added

* **frost:** verify ECHO receipts and stage approved migration ([#650](https://github.com/snfx-johaver/Athena/issues/650)) ([149a47e](https://github.com/snfx-johaver/Athena/commit/149a47ee4353094d27abeeda8876c3b0952331f1))


### Documentation

* list the staged migration helper in the layout ([#651](https://github.com/snfx-johaver/Athena/issues/651)) ([20fc241](https://github.com/snfx-johaver/Athena/commit/20fc2412f1c9f2ba2250c25356d75d0540e9ca1f))

## [5.110.1](https://github.com/snfx-johaver/Athena/compare/v5.110.0...v5.110.1) (2026-12-09)


### Fixed

* repair Admin controls and native task continuity ([#647](https://github.com/snfx-johaver/Athena/issues/647)) ([2e1a95e](https://github.com/snfx-johaver/Athena/commit/2e1a95e9f5e0ac8e32f622f688e726fa29da8701)), closes [#624](https://github.com/snfx-johaver/Athena/issues/624)
* **test:** align lifecycle source guard with replay callback ([#649](https://github.com/snfx-johaver/Athena/issues/649)) ([2edeb59](https://github.com/snfx-johaver/Athena/commit/2edeb59ffb2e7f3bcbeb1559d4f3cff817fc895b)), closes [#624](https://github.com/snfx-johaver/Athena/issues/624)
* **test:** restore isolated Admin OAuth fixture ([#648](https://github.com/snfx-johaver/Athena/issues/648)) ([214310d](https://github.com/snfx-johaver/Athena/commit/214310d270eb1697cd9747d7f4a7f1b60dc0fa5e)), closes [#624](https://github.com/snfx-johaver/Athena/issues/624)

## [5.110.0](https://github.com/snfx-johaver/Athena/compare/v5.109.6...v5.110.0) (2026-12-09)


### Added

* **frost:** rotate local background acknowledgements ([9848ad8](https://github.com/snfx-johaver/Athena/commit/9848ad8080f0252c46043ecbd1a10d75c78dcb93))


### Fixed

* acknowledge slow native tools in background ([df17429](https://github.com/snfx-johaver/Athena/commit/df17429910d7920ee000fa5e5083207bcfdb8963))
* add security icon fallbacks ([a35e551](https://github.com/snfx-johaver/Athena/commit/a35e5513fcfa866f2b815c42f1e27af8b0b5d745))
* **admin:** remove duplicate speech service check ([73e968f](https://github.com/snfx-johaver/Athena/commit/73e968f6a700215a3eb420484cf550a16d813c06))
* **car:** derive charging from measured vehicle evidence ([403bdcb](https://github.com/snfx-johaver/Athena/commit/403bdcbf2afa41baafa90ae9c3c053b28d4b3748))
* **forge:** restore mobile and release guards ([71eb1f3](https://github.com/snfx-johaver/Athena/commit/71eb1f33efb659aa79455d00c5e02410e30d76c6))
* **forge:** restore recovery test fixture scope ([b5e4d26](https://github.com/snfx-johaver/Athena/commit/b5e4d26d25e8a6200803428a34ef7221841d0260))
* **forge:** use static safe confirmation icon ([026f09f](https://github.com/snfx-johaver/Athena/commit/026f09f89b993bcb92b42f63f5befd089ed6782c))
* **frost:** expose native latency stage milestones ([ef82cd3](https://github.com/snfx-johaver/Athena/commit/ef82cd3085f6feeca67fa1b1d320974fb174bded))
* **frost:** localize unconfirmed browser outcomes ([5714756](https://github.com/snfx-johaver/Athena/commit/5714756c422861558866f8145a12945a4bb93f7e))
* **frost:** preserve foreground typed chat audio ([b594fae](https://github.com/snfx-johaver/Athena/commit/b594fae5e20314e0f8d54c14b6e33ff95bd92d7b))
* **frost:** report bounded wake briefing CI checks ([3c3c35c](https://github.com/snfx-johaver/Athena/commit/3c3c35c31fe999a6b7ee860d25cdaef5d001bc4f))
* **home:** preserve entity icons and clarify security readings ([bb93cae](https://github.com/snfx-johaver/Athena/commit/bb93caee4132339af835b615401d5de2ce783a19))
* improve compact widget layouts ([f972ec6](https://github.com/snfx-johaver/Athena/commit/f972ec6f12b8b73f717aba3d0f4b7a67d0e537c7))
* include GitHub in the wake briefing ([7a505f6](https://github.com/snfx-johaver/Athena/commit/7a505f6ac063b912aad602f866f563dcbfe29d21))
* **media:** report actual Sonos playback source ([708165a](https://github.com/snfx-johaver/Athena/commit/708165a22b0d7e9b230fb55d77402f4b086141da))
* **navigator:** bound quality adaptation and prefer shared camera location ([44b615e](https://github.com/snfx-johaver/Athena/commit/44b615e5601104fb46b3ca8a80f13ed39162f996))
* **navigator:** initialize meshes before overlay replay ([ccfa93f](https://github.com/snfx-johaver/Athena/commit/ccfa93fa5ea53e32908f46ff5fbb9193eb25e398))
* persist Keeper deadlines and refresh integrated asset keys ([8b9ffb2](https://github.com/snfx-johaver/Athena/commit/8b9ffb28372f73e0797f13b23c0e8aafddef7771))
* report browser and calls failures clearly ([b8b5cbd](https://github.com/snfx-johaver/Athena/commit/b8b5cbd921c140f91f3e092c4e818ec50463c2b1))
* surface unconfirmed native timeouts ([61dbe5e](https://github.com/snfx-johaver/Athena/commit/61dbe5e5ce83d85bb7d0ac7dad2054fe97198ad4))
* synchronize typed text with speech playback ([7a1ae60](https://github.com/snfx-johaver/Athena/commit/7a1ae60ba1598d3c06ec425a70b2f8f6240d8b5f))
* **widgets:** align NAS metrics and ignore calendar teardown aborts ([66d57e4](https://github.com/snfx-johaver/Athena/commit/66d57e4f59f0bb9711a4230969918254662e26ea))
* wire local acknowledgements and refresh asset keys ([470b5e9](https://github.com/snfx-johaver/Athena/commit/470b5e93920b52f3a4d56b563261935ba1c9bdc4))


### Maintenance

* align worktree with released main ([0213608](https://github.com/snfx-johaver/Athena/commit/02136081aef8f4ec377a6f38042fcc61dc0a1bd0))
* sync signed release baseline ([e4edc55](https://github.com/snfx-johaver/Athena/commit/e4edc55d43192085caeeb409ee3c0ef9bb390393))

## [5.109.6](https://github.com/snfx-johaver/Athena/compare/v5.109.5...v5.109.6) (2026-12-09)


### Fixed

* ship Navigator, widget and native task repairs ([#643](https://github.com/snfx-johaver/Athena/issues/643)) ([8ab6ca4](https://github.com/snfx-johaver/Athena/commit/8ab6ca4e75809d220b964489a0705a151eb6019f))

## [5.109.5](https://github.com/snfx-johaver/Athena/compare/v5.109.4...v5.109.5) (2026-12-09)


### Fixed

* **frost:** preserve vector map lifecycle and map-load budget ([be6b579](https://github.com/snfx-johaver/Athena/commit/be6b57922168f15f3fcc555b69674cdeeea9117e))

## [5.109.4](https://github.com/snfx-johaver/Athena/compare/v5.109.3...v5.109.4) (2026-12-09)


### Fixed

* **frost:** add map isolation and voice latency diagnostics ([#640](https://github.com/snfx-johaver/Athena/issues/640)) ([3eb75b7](https://github.com/snfx-johaver/Athena/commit/3eb75b78192986f3c88f837801e1fb033f905ec4))
* **test:** bind TTS diagnostics in installation route fixture ([#641](https://github.com/snfx-johaver/Athena/issues/641)) ([d775ef2](https://github.com/snfx-johaver/Athena/commit/d775ef2ff3b3db90ed2346ca22ca2b1a1eddebe6))

## [5.109.3](https://github.com/snfx-johaver/Athena/compare/v5.109.2...v5.109.3) (2026-12-09)


### Fixed

* **navigator:** retain usable map after vector fallback ([#639](https://github.com/snfx-johaver/Athena/issues/639)) ([243eed3](https://github.com/snfx-johaver/Athena/commit/243eed38bec802d3b56c9f21c6c34fe1c7b10f51))

## [5.109.2](https://github.com/snfx-johaver/Athena/compare/v5.109.1...v5.109.2) (2026-12-09)


### Fixed

* **admin:** share main login layout ([304fee7](https://github.com/snfx-johaver/Athena/commit/304fee78e0a56a2d0cfa55dadc312d114026b469))
* **mobile:** follow shared login stylesheet extraction ([9f1a642](https://github.com/snfx-johaver/Athena/commit/9f1a64231bf88bbf6eaa1ff70a1f7f8ba315154c))
* **navigator:** gate map layout and retry vector fallback [skip release] ([67e373e](https://github.com/snfx-johaver/Athena/commit/67e373e80128f2a2cc46bed37d3b6c6f9666365f))


### Changed

* **boards:** align target UI labels [skip release] ([0e923b5](https://github.com/snfx-johaver/Athena/commit/0e923b5930148cf2b60cd0cdc197342124203397)), closes [#631](https://github.com/snfx-johaver/Athena/issues/631)
* **boards:** retire redundant Keeper and Pulse targets [skip release] ([e447bfb](https://github.com/snfx-johaver/Athena/commit/e447bfbd2cc024dee247acde5848da57f9488a99))


### Maintenance

* remove unused files [skip release] ([16a7df0](https://github.com/snfx-johaver/Athena/commit/16a7df07b13c4d43449c1c6e9ed3bb768438ad5a))

## [5.109.1](https://github.com/snfx-johaver/Athena/compare/v5.109.0...v5.109.1) (2026-12-09)


### Fixed

* stream native Chat voice answers as sentences ([7c18044](https://github.com/snfx-johaver/Athena/commit/7c180440d796e593e436eb309766502bba567b2e))


### Maintenance

* update search chat source anchors ([1852f3d](https://github.com/snfx-johaver/Athena/commit/1852f3df61fb4f2a376816ebf698a61432430fd8))

## [5.109.0](https://github.com/snfx-johaver/Athena/compare/v5.108.2...v5.109.0) (2026-12-09)


### Added

* **frost:** stream voice sentences and follow-up listening ([aa23a2c](https://github.com/snfx-johaver/Athena/commit/aa23a2c6f8206a134ea187b4f373a01589368a95))


### Fixed

* **calendar:** isolate renderer and avoid console focus warnings [skip release] ([1458ac1](https://github.com/snfx-johaver/Athena/commit/1458ac19096b7d37b7de898b0253116ef5b92419))


### Documentation

* **architecture:** add Frost target architecture [skip release] ([b5cea05](https://github.com/snfx-johaver/Athena/commit/b5cea051cc2a1cbbfb3009c197bd0f1817e51c08))

## [5.108.2](https://github.com/snfx-johaver/Athena/compare/v5.108.1...v5.108.2) (2026-12-08)


### Fixed

* **navigator:** enable planning before first chat and recover widget errors ([#622](https://github.com/snfx-johaver/Athena/issues/622)) ([82d41e4](https://github.com/snfx-johaver/Athena/commit/82d41e4842fdab22f86233b2c214db85e41af50f))

## [5.108.1](https://github.com/snfx-johaver/Athena/compare/v5.108.0...v5.108.1) (2026-12-08)


### Fixed

* **home:** align section and contain forge overflow ([747d98a](https://github.com/snfx-johaver/Athena/commit/747d98a604bb6289db7629547867e2b23e0cb799))

## [5.108.0](https://github.com/snfx-johaver/Athena/compare/v5.107.0...v5.108.0) (2026-12-08)


### Added

* **communication:** retire obsolete board ([#619](https://github.com/snfx-johaver/Athena/issues/619)) ([bb36c57](https://github.com/snfx-johaver/Athena/commit/bb36c57eb560619593500055184b56d700c999ab))


### Fixed

* **communication:** retire obsolete board actions ([#620](https://github.com/snfx-johaver/Athena/issues/620)) ([914f027](https://github.com/snfx-johaver/Athena/commit/914f02793e9b8a6d4ed52cab6e95ea1c393ee1b2))

## [5.107.0](https://github.com/snfx-johaver/Athena/compare/v5.106.1...v5.107.0) (2026-12-08)


### Added

* **social:** move private draft queue and retire engagement ([#618](https://github.com/snfx-johaver/Athena/issues/618)) ([4753284](https://github.com/snfx-johaver/Athena/commit/4753284aee25c86b58330921cecb3d8b7e484bbd))

## [5.106.1](https://github.com/snfx-johaver/Athena/compare/v5.106.0...v5.106.1) (2026-12-08)


### Fixed

* **github:** discover repositories and preserve partial Board evidence ([b9a2c20](https://github.com/snfx-johaver/Athena/commit/b9a2c20bb4be34de4e5f60aa81f8a42fa61c012d))

## [5.106.0](https://github.com/snfx-johaver/Athena/compare/v5.105.3...v5.106.0) (2026-12-08)


### Added

* **admin:** unify GitHub integration settings ([aad9f11](https://github.com/snfx-johaver/Athena/commit/aad9f11dbab6322733935037d2090c85aae0c470))

## [5.105.3](https://github.com/snfx-johaver/Athena/compare/v5.105.2...v5.105.3) (2026-12-08)


### Fixed

* **frost:** address calendar and Navigator console errors ([#607](https://github.com/snfx-johaver/Athena/issues/607)) ([2aed487](https://github.com/snfx-johaver/Athena/commit/2aed487d4395eb2c41d125b552fc2021f75225df))

## [5.105.2](https://github.com/snfx-johaver/Athena/compare/v5.105.1...v5.105.2) (2026-12-08)


### Fixed

* **galaxy:** release WebGL contexts on disposal ([#606](https://github.com/snfx-johaver/Athena/issues/606)) ([2a89d5f](https://github.com/snfx-johaver/Athena/commit/2a89d5f29e79072ebb21cdd79074e2c542d4ec44))

## [5.105.1](https://github.com/snfx-johaver/Athena/compare/v5.105.0...v5.105.1) (2026-12-08)


### Fixed

* **frost:** migrate retired HUB widget placements ([#605](https://github.com/snfx-johaver/Athena/issues/605)) ([1601826](https://github.com/snfx-johaver/Athena/commit/160182680394a7f8f856db16e587e3a563e3720c))

## [5.105.0](https://github.com/snfx-johaver/Athena/compare/v5.104.2...v5.105.0) (2026-12-08)


### Added

* **forge:** manage the delivery token in Admin ([#594](https://github.com/snfx-johaver/Athena/issues/594)) ([8371492](https://github.com/snfx-johaver/Athena/commit/8371492b38a52f52de3c10e33916669827f24951))
* **frost:** isolate durable native tasks and align reversible controls ([#596](https://github.com/snfx-johaver/Athena/issues/596)) ([f5b718b](https://github.com/snfx-johaver/Athena/commit/f5b718ba1a985901a5d7cd44f53e730049e52eb7))


### Fixed

* **forge:** isolate delivery credential from runtime ([#601](https://github.com/snfx-johaver/Athena/issues/601)) ([77c757e](https://github.com/snfx-johaver/Athena/commit/77c757eefed85c9bbbc0be9b2320e0c2db0de1eb))
* **frost:** align home control skill approval metadata ([#597](https://github.com/snfx-johaver/Athena/issues/597)) ([b21115b](https://github.com/snfx-johaver/Athena/commit/b21115b9291db006ecd2edaefa771700dbffd920))
* **frost:** align KEEPER proposal contract validation ([#600](https://github.com/snfx-johaver/Athena/issues/600)) ([7368260](https://github.com/snfx-johaver/Athena/commit/7368260c7d791bd9d067eb307f6df4f8b8a25f88))
* **frost:** align private lens boards and observed health ([#595](https://github.com/snfx-johaver/Athena/issues/595)) ([5c5e374](https://github.com/snfx-johaver/Athena/commit/5c5e3744535e6c6159458259a25e2227aa09f287))
* **navigator:** allow Google vector map resources ([#602](https://github.com/snfx-johaver/Athena/issues/602)) ([4a523bb](https://github.com/snfx-johaver/Athena/commit/4a523bbe08b4071c07870d65245ee7520bd3defe))

## [5.104.2](https://github.com/snfx-johaver/Athena/compare/v5.104.1...v5.104.2) (2026-12-07)


### Fixed

* **frost:** align private guidance and inventory runtime gaps ([#593](https://github.com/snfx-johaver/Athena/issues/593)) ([0e470d9](https://github.com/snfx-johaver/Athena/commit/0e470d90f4ab110e9801966159d78f81103e164f))

## [5.104.1](https://github.com/snfx-johaver/Athena/compare/v5.104.0...v5.104.1) (2026-12-07)


### Fixed

* **keeper:** classify existing entity validation failures ([701f17a](https://github.com/snfx-johaver/Athena/commit/701f17a7d47b85ffc159a2ea031cab02da1675f4))
* **keeper:** diagnose lock failures and reconcile expired leases ([d231417](https://github.com/snfx-johaver/Athena/commit/d231417c586604620e274f5b8d4a09050f28f0b1))


### Documentation

* list Keeper diagnostics in project tree ([81b6fad](https://github.com/snfx-johaver/Athena/commit/81b6fad080255eb1e0cb6232351e8031d3dd3aad))

## [5.104.0](https://github.com/snfx-johaver/Athena/compare/v5.103.0...v5.104.0) (2026-12-07)


### Added

* **forge:** deliver confirmed drafts from Athena ([4cd133f](https://github.com/snfx-johaver/Athena/commit/4cd133f29c82c0334bf0c5e9c91172a91e54de54))

## [5.103.0](https://github.com/snfx-johaver/Athena/compare/v5.102.4...v5.103.0) (2026-12-07)


### Added

* **frost:** add durable background tasks ([6972ef6](https://github.com/snfx-johaver/Athena/commit/6972ef61247891731443cfaf592c7c6c1a61c7dd))


### Fixed

* **prompt:** preserve dynamic MCP context ordering ([e2fecbf](https://github.com/snfx-johaver/Athena/commit/e2fecbfd622723ad1c6695d9cf7c6604ac0f9343))
* **voice:** bump speech chunker cache key ([dfadb37](https://github.com/snfx-johaver/Athena/commit/dfadb3747480b48702b418f779afe3b4a2ce0a8c))


### Performance

* **voice:** stabilize prompts and first speech chunk ([9ff01a3](https://github.com/snfx-johaver/Athena/commit/9ff01a36ee402f7cbcb13fa3bc27b85df89780d2))


### Maintenance

* integrate merged FORGE changes ([b1030ef](https://github.com/snfx-johaver/Athena/commit/b1030ef689fa54df9e32b1a4be827fefb5111b43))

## [5.102.4](https://github.com/snfx-johaver/Athena/compare/v5.102.3...v5.102.4) (2026-12-07)


### Fixed

* **forge:** deliver approved drafts through native turns ([5a4759a](https://github.com/snfx-johaver/Athena/commit/5a4759a11e68ad625736684027ad87d455faa487))

## [5.102.3](https://github.com/snfx-johaver/Athena/compare/v5.102.2...v5.102.3) (2026-12-07)


### Fixed

* **keeper:** classify distinct evidence validation failures ([582f21b](https://github.com/snfx-johaver/Athena/commit/582f21b1b8914f7699c074ee3a10bf355e668acd))

## [5.102.2](https://github.com/snfx-johaver/Athena/compare/v5.102.1...v5.102.2) (2026-12-07)


### Fixed

* **keeper:** classify native completion validation failures ([4ce41c1](https://github.com/snfx-johaver/Athena/commit/4ce41c197d83b73fd1135ffe1ee0ff04e8572c06))

## [5.102.1](https://github.com/snfx-johaver/Athena/compare/v5.102.0...v5.102.1) (2026-12-07)


### Fixed

* **frost:** preserve OpenClaw warmup load settings ([b33f659](https://github.com/snfx-johaver/Athena/commit/b33f6599da6d96dfe8f1a0f35aaf4a6f2b800551))

## [5.102.0](https://github.com/snfx-johaver/Athena/compare/v5.101.3...v5.102.0) (2026-12-07)


### Added

* **forge:** consolidate delivery and retire unused Boards content ([#576](https://github.com/snfx-johaver/Athena/issues/576)) ([957d336](https://github.com/snfx-johaver/Athena/commit/957d33682d52bdb3490b83f0902f65e390b1f0ae))
* **frost:** retain and instrument voice model ([45b4ad4](https://github.com/snfx-johaver/Athena/commit/45b4ad4a24ef27d98c17f79e2a91cb6f69457e35))


### Fixed

* **forge:** preserve evidence without inferring publication structure ([#577](https://github.com/snfx-johaver/Athena/issues/577)) ([96b974e](https://github.com/snfx-johaver/Athena/commit/96b974e21b604da7453a5f65ae0b6e260728cdd4))
* **forge:** restore first-load Deliver and native readiness checks ([fce19b8](https://github.com/snfx-johaver/Athena/commit/fce19b80f630332781097f923614db0304a7ac12))

## [5.101.3](https://github.com/snfx-johaver/Athena/compare/v5.101.2...v5.101.3) (2026-12-07)


### Fixed

* **keeper:** reconcile manual discovery completion outcomes ([#574](https://github.com/snfx-johaver/Athena/issues/574)) ([80a20a1](https://github.com/snfx-johaver/Athena/commit/80a20a1d6cdbe89f3a753d5d96f934652b82440e))

## [5.101.2](https://github.com/snfx-johaver/Athena/compare/v5.101.1...v5.101.2) (2026-12-06)


### Fixed

* **keeper:** preserve native discovery completion arguments ([#571](https://github.com/snfx-johaver/Athena/issues/571)) ([f342697](https://github.com/snfx-johaver/Athena/commit/f342697d2a5ad5829a0167bf437666f859d796ea))

## [5.101.1](https://github.com/snfx-johaver/Athena/compare/v5.101.0...v5.101.1) (2026-12-06)


### Fixed

* **keeper:** repair manual discovery tool handoff ([#570](https://github.com/snfx-johaver/Athena/issues/570)) ([2cd5cd4](https://github.com/snfx-johaver/Athena/commit/2cd5cd4dfeee56cc5cca52bfd5e2de6c565556e2))

## [5.101.0](https://github.com/snfx-johaver/Athena/compare/v5.100.0...v5.101.0) (2026-12-06)


### Added

* **forge:** deliver via GitHub Copilot coding agent ([0d2dbb9](https://github.com/snfx-johaver/Athena/commit/0d2dbb9f7ed7af6a47578c2cf4f2ebd2edf42a07))
* **home-automation:** add opt-in vehicle card parity ([#562](https://github.com/snfx-johaver/Athena/issues/562)) ([e05ef8d](https://github.com/snfx-johaver/Athena/commit/e05ef8d2f8681c4780dd501285d8b7b8070d951f))
* **keeper:** add manual one-shot discovery ([#566](https://github.com/snfx-johaver/Athena/issues/566)) ([ff089bd](https://github.com/snfx-johaver/Athena/commit/ff089bdbd0d528cc3e1c1402f0de5db6845e8a03))


### Fixed

* **contacts:** show deletion progress and separate sync status ([1cad4a4](https://github.com/snfx-johaver/Athena/commit/1cad4a4e302ef3382669589ab7b901ada3640e71))
* **forge:** restore release regression ([#565](https://github.com/snfx-johaver/Athena/issues/565)) ([fa981c7](https://github.com/snfx-johaver/Athena/commit/fa981c7c56daf864a768e8acbce22205a9f53567))
* **home-automation:** maintain readable charge target status ([#563](https://github.com/snfx-johaver/Athena/issues/563)) ([28d8427](https://github.com/snfx-johaver/Athena/commit/28d8427bacad549ef2f5e6c7baadc6e3dcd5bcc0))
* **tests:** bind forge task in recovery fixture ([#567](https://github.com/snfx-johaver/Athena/issues/567)) ([63d254d](https://github.com/snfx-johaver/Athena/commit/63d254d5ef1179ddc9f5f3f50aea899e959a8024))

## [5.100.0](https://github.com/snfx-johaver/Athena/compare/v5.99.11...v5.100.0) (2026-12-06)


### Added

* **contacts:** add detail card, quality layer and Apple review ([4771c5b](https://github.com/snfx-johaver/Athena/commit/4771c5b36c69e90b7ac6c4393d9c797bf9c6c01e))
* **contacts:** add detail card, quality layer and Apple review ([#559](https://github.com/snfx-johaver/Athena/issues/559)) ([703b0ae](https://github.com/snfx-johaver/Athena/commit/703b0ae17e9a7792993397dde188ebef77c8f6b0))


### Fixed

* **contacts:** identify maps link as navigation ([183e484](https://github.com/snfx-johaver/Athena/commit/183e484402087e88697f5bbc29216f023f1bfce9))
* **contacts:** preserve minimum readable chip text ([9075df4](https://github.com/snfx-johaver/Athena/commit/9075df4b02638fa76ae50c73e377893a10f5588f))


### Documentation

* **contacts:** list quality regression suite in structure tree ([81ab48e](https://github.com/snfx-johaver/Athena/commit/81ab48e7b74d42b669c7f5afa81a49059ddad1ff))


### Maintenance

* **contacts:** resolve main conflicts and preserve asset versions ([7a7c0e2](https://github.com/snfx-johaver/Athena/commit/7a7c0e20edd750e32af81595e9fc04be2ff08304))

## [5.99.11](https://github.com/snfx-johaver/Athena/compare/v5.99.10...v5.99.11) (2026-12-06)


### Fixed

* **home-automation:** load car map without conversation ([#558](https://github.com/snfx-johaver/Athena/issues/558)) ([b2c4747](https://github.com/snfx-johaver/Athena/commit/b2c47475533316a06746c1a1cd7746e33f486acd))

## [5.99.10](https://github.com/snfx-johaver/Athena/compare/v5.99.9...v5.99.10) (2026-12-05)


### Fixed

* **home-automation:** restore car views and direct Companion controls ([#555](https://github.com/snfx-johaver/Athena/issues/555)) ([225d391](https://github.com/snfx-johaver/Athena/commit/225d39118cced7b1de61c7a51060a7224c696f12))

## [5.99.9](https://github.com/snfx-johaver/Athena/compare/v5.99.8...v5.99.9) (2026-12-05)


### Fixed

* **frost:** preserve voice continuity and live dictation ([96cd9c8](https://github.com/snfx-johaver/Athena/commit/96cd9c826db96b1f882cd669fca2ba07a6d7fcc1))
* **test:** cover live dictation language fallback ([5598535](https://github.com/snfx-johaver/Athena/commit/559853567e3f948bb921942060d459e0a9dcaeff))

## [5.99.8](https://github.com/snfx-johaver/Athena/compare/v5.99.7...v5.99.8) (2026-12-05)


### Fixed

* **calls:** use native gateway admission and add contact picker ([#553](https://github.com/snfx-johaver/Athena/issues/553)) ([c016d9c](https://github.com/snfx-johaver/Athena/commit/c016d9cbe827eafd998c0cf5e4690e9dc2114743))

## [5.99.7](https://github.com/snfx-johaver/Athena/compare/v5.99.6...v5.99.7) (2026-12-05)


### Fixed

* **keeper:** complete bounded discovery reconciliation ([#552](https://github.com/snfx-johaver/Athena/issues/552)) ([769848b](https://github.com/snfx-johaver/Athena/commit/769848b198f46688ccb7b76873524365d6cb94b0))

## [5.99.6](https://github.com/snfx-johaver/Athena/compare/v5.99.5...v5.99.6) (2026-12-05)


### Fixed

* **frost:** isolate dashboard and task observation rate limits ([#550](https://github.com/snfx-johaver/Athena/issues/550)) ([2bf121a](https://github.com/snfx-johaver/Athena/commit/2bf121ae6b16be9e1f395ab4ce2a6f164395731f))

## [5.99.5](https://github.com/snfx-johaver/Athena/compare/v5.99.4...v5.99.5) (2026-12-05)


### Fixed

* **communication:** respect Microsoft throttling ([bc6a881](https://github.com/snfx-johaver/Athena/commit/bc6a881dbcd5de3a9a54ef146695a3725af13eb2))
* **docs:** list communication request gate ([97f7c85](https://github.com/snfx-johaver/Athena/commit/97f7c85708f143150074d726d1b6235a51502444))

## [5.99.4](https://github.com/snfx-johaver/Athena/compare/v5.99.3...v5.99.4) (2026-12-05)


### Fixed

* **lights:** restore controls and scene coverflow ([#549](https://github.com/snfx-johaver/Athena/issues/549)) ([1b596e8](https://github.com/snfx-johaver/Athena/commit/1b596e8f59107595cbf12e85e9170c097ed545da))

## [5.99.3](https://github.com/snfx-johaver/Athena/compare/v5.99.2...v5.99.3) (2026-12-05)


### Fixed

* **keeper:** use native admission for discovery effects ([27e8463](https://github.com/snfx-johaver/Athena/commit/27e8463cf074cd4d90f2ee61be20f4f398e321b5))
* **widgets:** correct security counts and stale car readings ([#546](https://github.com/snfx-johaver/Athena/issues/546)) ([fb06d29](https://github.com/snfx-johaver/Athena/commit/fb06d29f3a83a8aa6bff388641dfd5bbe20a444c))

## [5.99.2](https://github.com/snfx-johaver/Athena/compare/v5.99.1...v5.99.2) (2026-12-05)


### Fixed

* **keeper:** isolate native presentation dependency closure ([#545](https://github.com/snfx-johaver/Athena/issues/545)) ([7ca98c9](https://github.com/snfx-johaver/Athena/commit/7ca98c9bdc3a3a92efe25a6843c573a217a4377f))

## [5.99.1](https://github.com/snfx-johaver/Athena/compare/v5.99.0...v5.99.1) (2026-12-04)


### Fixed

* **frost:** pause offscreen Curator Galaxy rendering ([#544](https://github.com/snfx-johaver/Athena/issues/544)) ([b831a89](https://github.com/snfx-johaver/Athena/commit/b831a89828402a9de34c6143384edc1c1020076d))

## [5.99.0](https://github.com/snfx-johaver/Athena/compare/v5.98.1...v5.99.0) (2026-12-04)


### Added

* **keeper:** add bounded source-backed content intelligence ([#541](https://github.com/snfx-johaver/Athena/issues/541)) ([c8f2780](https://github.com/snfx-johaver/Athena/commit/c8f27807469aa682990df84462037e20ffe82072))


### Fixed

* **keeper:** preserve legacy discovery settings ([#543](https://github.com/snfx-johaver/Athena/issues/543)) ([889498f](https://github.com/snfx-johaver/Athena/commit/889498f2bc81f1b3242f2a9da04660ee7ff0baa2))


### Documentation

* **keeper:** register content discovery source and tests ([#542](https://github.com/snfx-johaver/Athena/issues/542)) ([4e2da42](https://github.com/snfx-johaver/Athena/commit/4e2da424e0bda153c0e8cde0c081580a48d57586))

## [5.98.1](https://github.com/snfx-johaver/Athena/compare/v5.98.0...v5.98.1) (2026-12-04)


### Fixed

* **frost:** restore widget layout after attaching surface ([#540](https://github.com/snfx-johaver/Athena/issues/540)) ([22fd7f9](https://github.com/snfx-johaver/Athena/commit/22fd7f935f4b93803d64ee172dcdaaa20460558c))

## [5.98.0](https://github.com/snfx-johaver/Athena/compare/v5.97.7...v5.98.0) (2026-12-04)


### Added

* **communications:** add guarded Signal snapshot intake ([#539](https://github.com/snfx-johaver/Athena/issues/539)) ([7055012](https://github.com/snfx-johaver/Athena/commit/705501257773edcbe8e0154b96f9efa4ac9e5d69))

## [5.97.7](https://github.com/snfx-johaver/Athena/compare/v5.97.6...v5.97.7) (2026-12-04)


### Fixed

* **frost:** share widget layouts without locking controls ([#538](https://github.com/snfx-johaver/Athena/issues/538)) ([cb915bb](https://github.com/snfx-johaver/Athena/commit/cb915bb5389522c34b9efa1a4068aef50684ac62))

## [5.97.6](https://github.com/snfx-johaver/Athena/compare/v5.97.5...v5.97.6) (2026-12-04)


### Fixed

* **infrastructure:** restore missing readings and console links ([#536](https://github.com/snfx-johaver/Athena/issues/536)) ([8ee53f9](https://github.com/snfx-johaver/Athena/commit/8ee53f93fc4266f0120bdd035ce92a409f2f7cd0))

## [5.97.5](https://github.com/snfx-johaver/Athena/compare/v5.97.4...v5.97.5) (2026-12-04)


### Fixed

* **envoy:** read the bound private scheduler draft queue ([#534](https://github.com/snfx-johaver/Athena/issues/534)) ([a9da742](https://github.com/snfx-johaver/Athena/commit/a9da7423c3fdb49ac20a8c7571f86d92215815f9))


### Documentation

* register owner-bound queue reader module ([#535](https://github.com/snfx-johaver/Athena/issues/535)) ([e42f01d](https://github.com/snfx-johaver/Athena/commit/e42f01d75617081a9f0f83071375bc253dda93f4))

## [5.97.4](https://github.com/snfx-johaver/Athena/compare/v5.97.3...v5.97.4) (2026-12-04)


### Fixed

* **grid:** expire historical Loki container discoveries ([#533](https://github.com/snfx-johaver/Athena/issues/533)) ([876dd19](https://github.com/snfx-johaver/Athena/commit/876dd19965fc76b3d214a7fdf1da1040515cda6b))

## [5.97.3](https://github.com/snfx-johaver/Athena/compare/v5.97.2...v5.97.3) (2026-12-04)


### Fixed

* **keeper:** bound dense AGE path and universe reads ([#532](https://github.com/snfx-johaver/Athena/issues/532)) ([6f06f6e](https://github.com/snfx-johaver/Athena/commit/6f06f6e45c2008bf92db1d26e32998ab69dcbf0d))

## [5.97.2](https://github.com/snfx-johaver/Athena/compare/v5.97.1...v5.97.2) (2026-12-04)


### Fixed

* **keeper:** bound retained communication visibility proofs ([#531](https://github.com/snfx-johaver/Athena/issues/531)) ([b4f9ca1](https://github.com/snfx-johaver/Athena/commit/b4f9ca12c2243250232234f3785dc90d454a3049))

## [5.97.1](https://github.com/snfx-johaver/Athena/compare/v5.97.0...v5.97.1) (2026-12-04)


### Fixed

* **graph:** retain Explorer scene across Grid snapshots ([#530](https://github.com/snfx-johaver/Athena/issues/530)) ([a985ad8](https://github.com/snfx-johaver/Athena/commit/a985ad8537e3aea666511ffa7b009e206d4a1e6c))

## [5.97.0](https://github.com/snfx-johaver/Athena/compare/v5.96.0...v5.97.0) (2026-12-03)


### Added

* **keeper:** deliver cinematic Graph Explorer and bounded discovery ([#528](https://github.com/snfx-johaver/Athena/issues/528)) ([9915785](https://github.com/snfx-johaver/Athena/commit/9915785c4fe25a69d2df3168e55fc83985ad0b84))


### Fixed

* **graph:** respect shared readability and density ([41aa058](https://github.com/snfx-johaver/Athena/commit/41aa0581248504e72321c9f1c9d42e2c4cc54502))

## [5.96.0](https://github.com/snfx-johaver/Athena/compare/v5.95.7...v5.96.0) (2026-12-03)


### Added

* **ui:** align HA widgets, dialogs and session lifecycle ([#525](https://github.com/snfx-johaver/Athena/issues/525)) ([06158a8](https://github.com/snfx-johaver/Athena/commit/06158a86a672f47addb2efd2328acddf71bd9587))


### Fixed

* **ui:** preserve shared dialog readability contracts ([#526](https://github.com/snfx-johaver/Athena/issues/526)) ([bb33aa0](https://github.com/snfx-johaver/Athena/commit/bb33aa07d1d6a733a343d0265e42b29cdd713db8))

## [5.95.7](https://github.com/snfx-johaver/Athena/compare/v5.95.6...v5.95.7) (2026-12-03)


### Fixed

* align calendar scrollbar and patch compatible stack dependencies ([331c32c](https://github.com/snfx-johaver/Athena/commit/331c32c9d42b241aee7329613cc9d537d183da19))
* tighten To Do rows and improve activity tile readability ([#524](https://github.com/snfx-johaver/Athena/issues/524)) ([0289744](https://github.com/snfx-johaver/Athena/commit/0289744baeefe1d492d9433f6b1507460f7df5ad))

## [5.95.6](https://github.com/snfx-johaver/Athena/compare/v5.95.5...v5.95.6) (2026-12-03)


### Fixed

* **architecture:** expose graph explorer on saved instances ([#523](https://github.com/snfx-johaver/Athena/issues/523)) ([7498731](https://github.com/snfx-johaver/Athena/commit/74987315e41bc599867e2fcd4067f9c117a16725))

## [5.95.5](https://github.com/snfx-johaver/Athena/compare/v5.95.4...v5.95.5) (2026-12-03)


### Fixed

* **communication:** restore personal Microsoft inbox loading ([#521](https://github.com/snfx-johaver/Athena/issues/521)) ([ca62898](https://github.com/snfx-johaver/Athena/commit/ca6289870c2c2cd8198a9cb55d5ffc843bd1364d))

## [5.95.4](https://github.com/snfx-johaver/Athena/compare/v5.95.3...v5.95.4) (2026-12-03)


### Documentation

* **communication:** correct WhatsApp live capture limits ([#520](https://github.com/snfx-johaver/Athena/issues/520)) ([2eb712c](https://github.com/snfx-johaver/Athena/commit/2eb712c7a6cfef0ee6cb1086b52ce2e03609c80f))

## [5.95.3](https://github.com/snfx-johaver/Athena/compare/v5.95.2...v5.95.3) (2026-12-03)


### Fixed

* **communications:** bound archive bulk imports and throttled retries ([#519](https://github.com/snfx-johaver/Athena/issues/519)) ([cb7784e](https://github.com/snfx-johaver/Athena/commit/cb7784e8a1dfb2ce5ec685a7931b49a504f55026))

## [5.95.2](https://github.com/snfx-johaver/Athena/compare/v5.95.1...v5.95.2) (2026-12-03)


### Fixed

* **communication:** preserve available WhatsApp live capture ([09bdf16](https://github.com/snfx-johaver/Athena/commit/09bdf16339bf420cdc46c9164ab66271729b0b99))

## [5.95.1](https://github.com/snfx-johaver/Athena/compare/v5.95.0...v5.95.1) (2026-12-03)


### Fixed

* **architecture:** allow bounded HA integration health reads ([5fd5c19](https://github.com/snfx-johaver/Athena/commit/5fd5c19f907b3f3755ce964c4b3be82c2bcefc65))

## [5.95.0](https://github.com/snfx-johaver/Athena/compare/v5.94.0...v5.95.0) (2026-12-03)


### Added

* **communication:** support WhatsApp backup archives ([a4f27a4](https://github.com/snfx-johaver/Athena/commit/a4f27a4d4e2a0c94dca808430ad7131b8964b56d))

## [5.94.0](https://github.com/snfx-johaver/Athena/compare/v5.93.4...v5.94.0) (2026-12-03)


### Added

* redesign home automation status ([b43f306](https://github.com/snfx-johaver/Athena/commit/b43f30669390b5fe4fff37829c8c7536dce7b68e))

## [5.93.4](https://github.com/snfx-johaver/Athena/compare/v5.93.3...v5.93.4) (2026-12-03)


### Fixed

* guard messaging history and GitHub greetings ([faa8d9c](https://github.com/snfx-johaver/Athena/commit/faa8d9cb57dc0793d2ce8fc2450e820b05e6ae51))

## [5.93.3](https://github.com/snfx-johaver/Athena/compare/v5.93.2...v5.93.3) (2026-12-03)


### Fixed

* refine infrastructure widgets and Graph sync ([198d39c](https://github.com/snfx-johaver/Athena/commit/198d39cb6f15e5194dd676fef78c0c8e36046c52))

## [5.93.2](https://github.com/snfx-johaver/Athena/compare/v5.93.1...v5.93.2) (2026-12-03)


### Fixed

* reconcile Signal sent-sync and AGE values ([#512](https://github.com/snfx-johaver/Athena/issues/512)) ([b8160b4](https://github.com/snfx-johaver/Athena/commit/b8160b47cc9142f27cca7eab38b2222b90ce1d46))

## [5.93.1](https://github.com/snfx-johaver/Athena/compare/v5.93.0...v5.93.1) (2026-12-03)


### Fixed

* avoid reserved count alias in graph explorer ([#511](https://github.com/snfx-johaver/Athena/issues/511)) ([267016a](https://github.com/snfx-johaver/Athena/commit/267016a6fdc486006fb1d026d07eba32cb9fcab6))

## [5.93.0](https://github.com/snfx-johaver/Athena/compare/v5.92.0...v5.93.0) (2026-12-03)


### Added

* add private Keeper Graph Explorer ([#506](https://github.com/snfx-johaver/Athena/issues/506)) ([dccc51d](https://github.com/snfx-johaver/Athena/commit/dccc51d6c362dd57bc7f55215b50a1c6c3a3d97c))
* **communication:** support Signal account-wide capture ([#509](https://github.com/snfx-johaver/Athena/issues/509)) ([4cddecb](https://github.com/snfx-johaver/Athena/commit/4cddecbf751f561d2fa6b09e1dcabc2c6d3bcb29))
* **frost:** add configurable infrastructure devices ([#504](https://github.com/snfx-johaver/Athena/issues/504)) ([f38460e](https://github.com/snfx-johaver/Athena/commit/f38460e12697de8c4fd6d75e7ed10921a867ccc6))


### Fixed

* isolate infrastructure widget styles ([#508](https://github.com/snfx-johaver/Athena/issues/508)) ([f30c1bd](https://github.com/snfx-johaver/Athena/commit/f30c1bd3072fd40b0aa0b272c319d7233a90e51c))
* respect graph explorer minimum text size ([#507](https://github.com/snfx-johaver/Athena/issues/507)) ([a230886](https://github.com/snfx-johaver/Athena/commit/a2308861917f3ab3caae6b6b4c702f0bba604121))


### Documentation

* list Signal supervisor test in project tree ([#510](https://github.com/snfx-johaver/Athena/issues/510)) ([418cf8c](https://github.com/snfx-johaver/Athena/commit/418cf8ca5830f1366ed034e449743a1615b6833a))

## [5.92.0](https://github.com/snfx-johaver/Athena/compare/v5.91.0...v5.92.0) (2026-12-03)


### Added

* **communication:** add qualified messaging corpus acquisition ([#502](https://github.com/snfx-johaver/Athena/issues/502)) ([d07bd0e](https://github.com/snfx-johaver/Athena/commit/d07bd0e0520f2dc8580acbeaf04855d1b7ec0228))

## [5.91.0](https://github.com/snfx-johaver/Athena/compare/v5.90.0...v5.91.0) (2026-12-03)


### Added

* **home:** add paired Home Automation widgets and settings ([065119c](https://github.com/snfx-johaver/Athena/commit/065119ca69a36c10209a57655d769366ef3695e7))
* refine communications and Frost controls ([cc3035f](https://github.com/snfx-johaver/Athena/commit/cc3035f3bf5021fabef470e29d0785af7829182f))

## [5.90.0](https://github.com/snfx-johaver/Athena/compare/v5.89.0...v5.90.0) (2026-12-02)


### Added

* **tubeqr:** add Imgflip meme generator tab ([#499](https://github.com/snfx-johaver/Athena/issues/499)) ([6ab6dc8](https://github.com/snfx-johaver/Athena/commit/6ab6dc8b3c11e9f9d1393b2acbcf8c2746b4cb70))


### Fixed

* **tubeqr:** preserve meme caption selection and readable thumbnails ([#500](https://github.com/snfx-johaver/Athena/issues/500)) ([d464f1b](https://github.com/snfx-johaver/Athena/commit/d464f1bf46d56f4d83600dcf9e01d7d98fa2a190))

## [5.89.0](https://github.com/snfx-johaver/Athena/compare/v5.88.0...v5.89.0) (2026-12-02)


### Added

* **mail:** add folder and message list controls ([#497](https://github.com/snfx-johaver/Athena/issues/497)) ([45ac053](https://github.com/snfx-johaver/Athena/commit/45ac0536bcc6484c4ed8e482315398292394f819))


### Fixed

* **mail:** preserve agenda heading font floor ([#498](https://github.com/snfx-johaver/Athena/issues/498)) ([d8ec6c0](https://github.com/snfx-johaver/Athena/commit/d8ec6c0969c6ec5c3e70a97d7e6ee49bc550756e))

## [5.88.0](https://github.com/snfx-johaver/Athena/compare/v5.87.2...v5.88.0) (2026-12-02)


### Added

* **communications:** add email cache periods and popup controls ([1e55e53](https://github.com/snfx-johaver/Athena/commit/1e55e53a8d5f55f87568d10c939e1d24f6fe5898))

## [5.87.2](https://github.com/snfx-johaver/Athena/compare/v5.87.1...v5.87.2) (2026-12-02)


### Fixed

* **communications:** declare native tool contracts ([9a2ca41](https://github.com/snfx-johaver/Athena/commit/9a2ca41301a3356fac3f2501a2e79fd3cb8af928))

## [5.87.1](https://github.com/snfx-johaver/Athena/compare/v5.87.0...v5.87.1) (2026-12-02)


### Fixed

* **ui:** anchor mobile effects controls at bottom right ([#494](https://github.com/snfx-johaver/Athena/issues/494)) ([ada7b6d](https://github.com/snfx-johaver/Athena/commit/ada7b6db79c1ce6fc1791a9b5085b3a117c51f0d))

## [5.87.0](https://github.com/snfx-johaver/Athena/compare/v5.86.0...v5.87.0) (2026-12-02)


### Added

* **communications:** add durable communications corpus and unified retrieval ([4f571b6](https://github.com/snfx-johaver/Athena/commit/4f571b66cebf93eac9130451e145558a05f56eb0))


### Fixed

* **communications:** document corpus files in project layout ([bf480ca](https://github.com/snfx-johaver/Athena/commit/bf480cab23ed022609fdff0f987f5c55681f1059))
* expose shared administrator authority check ([e60dfcb](https://github.com/snfx-johaver/Athena/commit/e60dfcbedc47fed9dd3c3ffac0ee9a7047710350))

## [5.86.0](https://github.com/snfx-johaver/Athena/compare/v5.85.1...v5.86.0) (2026-12-02)


### Added

* **frost:** add GeoCities paperclip avatar ([5a4546a](https://github.com/snfx-johaver/Athena/commit/5a4546a23a749a8b0c1f3abbe44ff7805096b4ca))
* **frost:** rename Microsoft To Do widget [skip release] ([4b227b4](https://github.com/snfx-johaver/Athena/commit/4b227b4be22e8dcbe2f271c8c11e461ea3bb20ee))

## [5.85.1](https://github.com/snfx-johaver/Athena/compare/v5.85.0...v5.85.1) (2026-12-02)


### Fixed

* **frost:** advance app cache key after rebase ([2909f63](https://github.com/snfx-johaver/Athena/commit/2909f63a64f5ad2402f5f88f7e8b79d54049330f))
* **frost:** keep widget animations clear of compact metrics ([1e218ee](https://github.com/snfx-johaver/Athena/commit/1e218ee8323218f7034aa70391bdbda0595ac8b7))
* **frost:** keep widget animations clear of compact metrics ([a9c239b](https://github.com/snfx-johaver/Athena/commit/a9c239b1fba16675be7c6438ff31e8e5cc9d021a))
* **frost:** show live local and frontier routing ([c2d32f7](https://github.com/snfx-johaver/Athena/commit/c2d32f767c4c747da63663b28749f7d9d05a8142))

## [5.85.0](https://github.com/snfx-johaver/Athena/compare/v5.84.2...v5.85.0) (2026-12-01)


### Added

* **communication:** improve Contacts and rich Email interfaces ([df943fc](https://github.com/snfx-johaver/Athena/commit/df943fca1249f186c9ce5a681fd60e0a21643d09))


### Fixed

* **communication:** correct Apple scope, Contacts paging and Calendar indicators [skip release] ([a28cd4d](https://github.com/snfx-johaver/Athena/commit/a28cd4df76a2a11213639e7c8e416371936034c7))

## [5.84.2](https://github.com/snfx-johaver/Athena/compare/v5.84.1...v5.84.2) (2026-12-01)


### Fixed

* **frost:** keep corner widget and controls within viewport ([868e4c8](https://github.com/snfx-johaver/Athena/commit/868e4c8f1c4d83a7711cc73063c4beb08f9de854))

## [5.84.1](https://github.com/snfx-johaver/Athena/compare/v5.84.0...v5.84.1) (2026-12-01)


### Fixed

* **communications:** bind standalone read policy identity ([#482](https://github.com/snfx-johaver/Athena/issues/482)) ([db7b8ff](https://github.com/snfx-johaver/Athena/commit/db7b8ff80fb3f3881bfb1832a43d3de703e713f8))

## [5.84.0](https://github.com/snfx-johaver/Athena/compare/v5.83.2...v5.84.0) (2026-12-01)


### Added

* **communication:** simplify setup and fix iCloud Contacts [skip release] ([bcaeab8](https://github.com/snfx-johaver/Athena/commit/bcaeab8bd2d1d3c06a19bb0ade806748c851d6a7))


### Fixed

* **communication:** consolidate site editor sections ([df652ce](https://github.com/snfx-johaver/Athena/commit/df652ce1e73191914abfc398297898bcefc5d141))
* **communications:** authorize personal Frost chats explicitly ([#481](https://github.com/snfx-johaver/Athena/issues/481)) ([15a04fa](https://github.com/snfx-johaver/Athena/commit/15a04fa32675aef12ece56cc28901861c1b4bc17))

## [5.83.2](https://github.com/snfx-johaver/Athena/compare/v5.83.1...v5.83.2) (2026-12-01)


### Fixed

* **admin:** keep headers plain and move Identity save to the top ([4033a93](https://github.com/snfx-johaver/Athena/commit/4033a93a42c28f125ae629627a4ea309fa0674f7))

## [5.83.1](https://github.com/snfx-johaver/Athena/compare/v5.83.0...v5.83.1) (2026-12-01)


### Fixed

* **admin:** give section headings themed card backgrounds ([df0e45c](https://github.com/snfx-johaver/Athena/commit/df0e45c360f5ffc8d4331e03469c3921c90435bb))

## [5.83.0](https://github.com/snfx-johaver/Athena/compare/v5.82.1...v5.83.0) (2026-12-01)


### Added

* **frost:** redesign composer model and sharing controls ([#470](https://github.com/snfx-johaver/Athena/issues/470)) ([330afc7](https://github.com/snfx-johaver/Athena/commit/330afc726d5a327dca9eee3d16a89a0146ce93bc))

## [5.82.1](https://github.com/snfx-johaver/Athena/compare/v5.82.0...v5.82.1) (2026-12-01)


### Fixed

* **widgets:** simplify defaults and make particle motion visible ([#469](https://github.com/snfx-johaver/Athena/issues/469)) ([2c823cf](https://github.com/snfx-johaver/Athena/commit/2c823cfebaeb88be40732f965deb784c083631aa))

## [5.82.0](https://github.com/snfx-johaver/Athena/compare/v5.81.0...v5.82.0) (2026-12-01)


### Added

* **voice:** add visual wake and greeting configuration ([b70865d](https://github.com/snfx-johaver/Athena/commit/b70865d39c5c478bb0eb1bb0aab97b9269020d4d))


### Fixed

* **communication:** group workspaces in the section menu ([e23ac3b](https://github.com/snfx-johaver/Athena/commit/e23ac3b56af06746e99094a4b5315f93f9b69152))
* **ui:** keep Boards and Media menus on one row ([167fa79](https://github.com/snfx-johaver/Athena/commit/167fa7989176bd97ff40640907c77f18b2f6dd60))

## [5.81.0](https://github.com/snfx-johaver/Athena/compare/v5.80.0...v5.81.0) (2026-12-01)


### Added

* **communication:** add personal workspaces and shared provider services ([0f1e10d](https://github.com/snfx-johaver/Athena/commit/0f1e10d1eedfacd7056834123e3d5c12dd614150))

## [5.80.0](https://github.com/snfx-johaver/Athena/compare/v5.79.3...v5.80.0) (2026-12-01)


### Added

* **home:** isolate Home Automation as an optional module ([1dec4d7](https://github.com/snfx-johaver/Athena/commit/1dec4d717f3b58fd0905502047579e45103aaaf8))
* **ui:** enforce screenshot-matched minimum text size [skip release] ([d4853ef](https://github.com/snfx-johaver/Athena/commit/d4853ef833d7b54d75a72a32eed6d7439a0b7746))


### Fixed

* **admin:** consolidate identity and sound preferences ([#458](https://github.com/snfx-johaver/Athena/issues/458)) ([ef8a4bd](https://github.com/snfx-johaver/Athena/commit/ef8a4bdf77a2cec87207ce9e14e16af5281b6c56))
* **content:** preserve saved section display labels [skip release] ([a9bae04](https://github.com/snfx-johaver/Athena/commit/a9bae04223bbde175d6652939ff61e1486c1fd8b))
* **identity:** align deployment branding and assistant display names ([551dc9d](https://github.com/snfx-johaver/Athena/commit/551dc9dcc5cbb761cef57a4906db18004e11b04f))
* **ui:** align menu typography and integration submenu [skip release] ([1186e85](https://github.com/snfx-johaver/Athena/commit/1186e8505aa9f49d4b163334cc25186ffcde9dcd))
* **ui:** align Social menus and Systems headings ([1a8f464](https://github.com/snfx-johaver/Athena/commit/1a8f46433dd91aa576d4d6e4b96759903383fef1))
* **ui:** share front-page navigation controls with admin [skip release] ([2a6928a](https://github.com/snfx-johaver/Athena/commit/2a6928aee3327af5157ff98afd51960bfa960bfe))

## [5.79.3](https://github.com/snfx-johaver/Athena/compare/v5.79.2...v5.79.3) (2026-11-30)


### Fixed

* **media:** honor reduced motion for active status icons ([#455](https://github.com/snfx-johaver/Athena/issues/455)) ([64113b6](https://github.com/snfx-johaver/Athena/commit/64113b6284b425a132cc2782438f6b6ecc714b70))

## [5.79.2](https://github.com/snfx-johaver/Athena/compare/v5.79.1...v5.79.2) (2026-11-30)


### Fixed

* **admin:** group layout and theme under content ([0c337cc](https://github.com/snfx-johaver/Athena/commit/0c337ccff99778680b11d926ee60f6ff804135e3))

## [5.79.1](https://github.com/snfx-johaver/Athena/compare/v5.79.0...v5.79.1) (2026-11-30)


### Fixed

* **media:** unify safe cleanup controls and animated statuses ([76032fb](https://github.com/snfx-johaver/Athena/commit/76032fbd590dfbb176a103d807a57bc98f40c32d))

## [5.79.0](https://github.com/snfx-johaver/Athena/compare/v5.78.1...v5.79.0) (2026-11-30)


### Added

* **content:** add configurable navigation images ([#450](https://github.com/snfx-johaver/Athena/issues/450)) ([d6ef4bf](https://github.com/snfx-johaver/Athena/commit/d6ef4bfae5bb56a606c5aa6e221421d6b6ae0c60))


### Fixed

* **test:** load navigation image helper in Admin fixture ([#453](https://github.com/snfx-johaver/Athena/issues/453)) ([7c291b1](https://github.com/snfx-johaver/Athena/commit/7c291b1e455d5225caf6fdae1882822ee6f1d6e3))

## [5.78.1](https://github.com/snfx-johaver/Athena/compare/v5.78.0...v5.78.1) (2026-11-30)


### Fixed

* **openclaw:** verify native cron scheduling readbacks ([#448](https://github.com/snfx-johaver/Athena/issues/448)) ([20badde](https://github.com/snfx-johaver/Athena/commit/20baddefa9153c9d54d46f36494c9a3d9317b387))

## [5.78.0](https://github.com/snfx-johaver/Athena/compare/v5.77.1...v5.78.0) (2026-11-30)


### Added

* **theme:** add shared site-wide font sizing ([#445](https://github.com/snfx-johaver/Athena/issues/445)) ([1374832](https://github.com/snfx-johaver/Athena/commit/1374832ae29ae4824d939c811eff2c3e22f3d3a6))


### Fixed

* **calendar:** allow same-origin renderer embedding ([e689cfb](https://github.com/snfx-johaver/Athena/commit/e689cfbba96099a03f675e434de5ce8a2e66d461))
* **test:** permit newer board stylesheet cache revisions ([#446](https://github.com/snfx-johaver/Athena/issues/446)) ([50670aa](https://github.com/snfx-johaver/Athena/commit/50670aa2882b83bfe30a22d973ed20a1f0c878d5))
* **theme:** scope font controls and refresh asset guards ([#449](https://github.com/snfx-johaver/Athena/issues/449)) ([8eea239](https://github.com/snfx-johaver/Athena/commit/8eea239711f59ae6f67b82ad8f74f9ae146d5465))

## [5.77.1](https://github.com/snfx-johaver/Athena/compare/v5.77.0...v5.77.1) (2026-11-30)


### Fixed

* **calls:** explain Twilio compliance refusals safely ([c71a145](https://github.com/snfx-johaver/Athena/commit/c71a145d3b7ac64d4ca68da667a23c12b1a4a36b))

## [5.77.0](https://github.com/snfx-johaver/Athena/compare/v5.76.2...v5.77.0) (2026-11-30)


### Added

* **home:** add Home section and move Communication to NEXUS ([89b2ca0](https://github.com/snfx-johaver/Athena/commit/89b2ca0bf9ed440d1d42d75b763a4896f0d164d8))

## [5.76.2](https://github.com/snfx-johaver/Athena/compare/v5.76.1...v5.76.2) (2026-11-30)

## [5.76.1](https://github.com/snfx-johaver/Athena/compare/v5.76.0...v5.76.1) (2026-11-30)


### Fixed

* **calendar:** restore native calendar reads and settings ([926fd2e](https://github.com/snfx-johaver/Athena/commit/926fd2e44c7fd834e09a3dd134b7ae8396aa3c22))

## [5.76.0](https://github.com/snfx-johaver/Athena/compare/v5.75.0...v5.76.0) (2026-11-30)


### Added

* **theme:** add GeoCities skin and homepage theme dial ([#438](https://github.com/snfx-johaver/Athena/issues/438)) ([08d583a](https://github.com/snfx-johaver/Athena/commit/08d583a1294b1043f53b4e9595a17f2bf0dedf61))


### Fixed

* **test:** decouple hologram motifs from theme ordering ([#440](https://github.com/snfx-johaver/Athena/issues/440)) ([7b44f4a](https://github.com/snfx-johaver/Athena/commit/7b44f4aac5ef2dfa3d9599fd460c4dae1b8a58d0))
* **test:** preserve scoped theme font reachability ([#439](https://github.com/snfx-johaver/Athena/issues/439)) ([2d84ceb](https://github.com/snfx-johaver/Athena/commit/2d84ceb16b14ff98031ec5b30602da0b0a0a3f5f))

## [5.75.0](https://github.com/snfx-johaver/Athena/compare/v5.74.0...v5.75.0) (2026-11-30)


### Added

* **frost:** add reviewed outbound calls and Azure Speech backup ([#435](https://github.com/snfx-johaver/Athena/issues/435)) ([1ddb6ca](https://github.com/snfx-johaver/Athena/commit/1ddb6ca33c8e76f042be60005f01afadac998e90))


### Fixed

* **frost:** complete Calls regression and guidance wiring ([#437](https://github.com/snfx-johaver/Athena/issues/437)) ([3af9011](https://github.com/snfx-johaver/Athena/commit/3af9011712f9dd89fce9219fcf74c2afc45bb631))

## [5.74.0](https://github.com/snfx-johaver/Athena/compare/v5.73.0...v5.74.0) (2026-11-30)


### Added

* **tubeqr:** move short links into TinyTubeQR tab ([#436](https://github.com/snfx-johaver/Athena/issues/436)) ([e18e4b5](https://github.com/snfx-johaver/Athena/commit/e18e4b51168fbef054ef41f62509559d05e1b102))

## [5.73.0](https://github.com/snfx-johaver/Athena/compare/v5.72.0...v5.73.0) (2026-11-30)


### Added

* **media:** add shared cleanup controls and harden processing ([330c900](https://github.com/snfx-johaver/Athena/commit/330c900c3e226210ac7a6384519e1724f1c655e0))

## [5.72.0](https://github.com/snfx-johaver/Athena/compare/v5.71.0...v5.72.0) (2026-11-29)


### Added

* **frost:** refine widget visuals, clock and weather layout ([#430](https://github.com/snfx-johaver/Athena/issues/430)) ([55cf706](https://github.com/snfx-johaver/Athena/commit/55cf706f30e93e16698c5cfe5b32f5cb5dc5e118))


### Fixed

* **frost:** honor source-confirmed widget freshness ([#431](https://github.com/snfx-johaver/Athena/issues/431)) [skip release] ([0b6e9c5](https://github.com/snfx-johaver/Athena/commit/0b6e9c594b7d0084513bcb31e047614622b8e45c))
* **media:** gate review on verified finalization ([#432](https://github.com/snfx-johaver/Athena/issues/432)) ([d23b711](https://github.com/snfx-johaver/Athena/commit/d23b7112691397acc0bdc88f06f45910daa93cde))

## [5.71.0](https://github.com/snfx-johaver/Athena/compare/v5.70.0...v5.71.0) (2026-11-29)


### Added

* **frost:** add Outlook and Google calendar widget ([#427](https://github.com/snfx-johaver/Athena/issues/427)) ([ae9f789](https://github.com/snfx-johaver/Athena/commit/ae9f7890b6de27d234f15595ca9cca36d223b7e5))


### Fixed

* **ci:** account for the isolated calendar widget ([#429](https://github.com/snfx-johaver/Athena/issues/429)) ([e28583e](https://github.com/snfx-johaver/Athena/commit/e28583e72228313e089aae5af459ccb8b7d4e53a))


### Documentation

* **frost:** register calendar files in README tree ([#428](https://github.com/snfx-johaver/Athena/issues/428)) ([72e26f7](https://github.com/snfx-johaver/Athena/commit/72e26f79b24421b594548583c32920eb1f35b06f))

## [5.70.0](https://github.com/snfx-johaver/Athena/compare/v5.69.5...v5.70.0) (2026-11-29)


### Added

* refine Admin speech controls and default routing maps to 3D ([0f8312d](https://github.com/snfx-johaver/Athena/commit/0f8312d7ce34a5ce69bfcf376e12cb5b5abd9819))


### Fixed

* **speech:** initialize the limiter before registering ElevenLabs ([86a251b](https://github.com/snfx-johaver/Athena/commit/86a251b48e0d045a49edf8e1bddc88da44d695fe))

## [5.69.5](https://github.com/snfx-johaver/Athena/compare/v5.69.4...v5.69.5) (2026-11-29)


### Fixed

* **auth:** make integration access tokens system-wide ([18596f9](https://github.com/snfx-johaver/Athena/commit/18596f98ea313c19f94d82d325318846049f2195))


### Documentation

* **frost:** retain only outstanding review work [skip release] ([44ecae3](https://github.com/snfx-johaver/Athena/commit/44ecae389e9ec6e46d7b14f43d780d6cd6cafc0a))
* make new-user installation guidance current-only [skip release] ([d9e2fbc](https://github.com/snfx-johaver/Athena/commit/d9e2fbcb3fa5cdf798b4fff008defc9de7777995))

## [5.69.4](https://github.com/snfx-johaver/Athena/compare/v5.69.3...v5.69.4) (2026-11-28)


### Fixed

* **media:** await worker readiness before startup activation ([eff13d5](https://github.com/snfx-johaver/Athena/commit/eff13d53cc880e67bb33d688c7c77f095d8c46f7))

## [5.69.3](https://github.com/snfx-johaver/Athena/compare/v5.69.2...v5.69.3) (2026-11-28)


### Fixed

* **frost:** repair native board automations and Knowledge sync ([3692a37](https://github.com/snfx-johaver/Athena/commit/3692a37bc5fffd936af78166a62a477b2463b7d1))

## [5.69.2](https://github.com/snfx-johaver/Athena/compare/v5.69.1...v5.69.2) (2026-11-28)


### Documentation

* **frost:** refresh outstanding review after qualified rollout ([4ecaf3f](https://github.com/snfx-johaver/Athena/commit/4ecaf3f54f25d4c3a57fee70433e17b0d431d5be))

## [5.69.1](https://github.com/snfx-johaver/Athena/compare/v5.69.0...v5.69.1) (2026-11-28)


### Fixed

* **frost:** refine widget motion, compact controls and Car presentation ([b40f787](https://github.com/snfx-johaver/Athena/commit/b40f7876fc69c460e6fc4a872b40405f5a07d1c3))
* **frost:** support deliberate native saved-chat deletion ([#413](https://github.com/snfx-johaver/Athena/issues/413)) ([bcdf066](https://github.com/snfx-johaver/Athena/commit/bcdf066da55834e50e77e80b3fc4b124faa90d94))
* **monitoring:** preserve redacted failures and stock WhatsApp status ([d12e2cd](https://github.com/snfx-johaver/Athena/commit/d12e2cd4cb722096a3b481144669a11d99e42bff))
* **monitoring:** select authenticated hub group evidence ([#417](https://github.com/snfx-johaver/Athena/issues/417)) ([4a91808](https://github.com/snfx-johaver/Athena/commit/4a91808d532294b7ed53252bd3065d9d9821e97e))
* **updates:** preserve truthful deployment provenance ([#412](https://github.com/snfx-johaver/Athena/issues/412)) ([018acdf](https://github.com/snfx-johaver/Athena/commit/018acdf722973f6baeab9607eaace384479dec9d))
* **voice:** bound readout latency and normalize spoken technical text ([0c2bad9](https://github.com/snfx-johaver/Athena/commit/0c2bad985bc571031d64f86c7bc1bd088ddf6bdf))


### Changed

* integrate qualified cleanup and refresh outstanding review ([#414](https://github.com/snfx-johaver/Athena/issues/414)) ([81535eb](https://github.com/snfx-johaver/Athena/commit/81535ebf165278cc29c1c790bfdfcf775f7442ae))

## [5.69.0](https://github.com/snfx-johaver/Athena/compare/v5.68.1...v5.69.0) (2026-11-27)


### Added

* **frost:** add distinct capture icons and small captions ([#409](https://github.com/snfx-johaver/Athena/issues/409)) ([b3a6efd](https://github.com/snfx-johaver/Athena/commit/b3a6efdf9682399056d82d58abffa4261777b91a))

## [5.68.1](https://github.com/snfx-johaver/Athena/compare/v5.68.0...v5.68.1) (2026-11-27)

## [5.68.0](https://github.com/snfx-johaver/Athena/compare/v5.67.0...v5.68.0) (2026-11-27)


### Added

* **frost:** add native screen, camera and voice input controls ([#407](https://github.com/snfx-johaver/Athena/issues/407)) ([7df5a70](https://github.com/snfx-johaver/Athena/commit/7df5a7089c8f4082668b764287ecd11a605d8a18))

## [5.67.0](https://github.com/snfx-johaver/Athena/compare/v5.66.2...v5.67.0) (2026-11-27)


### Added

* **frost:** add shared Code widgets and native project navigation ([#405](https://github.com/snfx-johaver/Athena/issues/405)) ([053737c](https://github.com/snfx-johaver/Athena/commit/053737c7d82266b3a123cbfab00d35d66ed6c587))


### Fixed

* **frost:** register Code widget context and shared commands ([#406](https://github.com/snfx-johaver/Athena/issues/406)) ([bab6c0a](https://github.com/snfx-johaver/Athena/commit/bab6c0ad23c231f0c295e7a7e8173369980145f8))

## [5.66.2](https://github.com/snfx-johaver/Athena/compare/v5.66.1...v5.66.2) (2026-11-27)


### Fixed

* **frost:** correct widget interactions and preserve native experiences ([8de74fe](https://github.com/snfx-johaver/Athena/commit/8de74fe3ad162d59d273eaecbc17783e63a2af55))

## [5.66.1](https://github.com/snfx-johaver/Athena/compare/v5.66.0...v5.66.1) (2026-11-26)


### Fixed

* correct dashboard widget layout and controls ([02e5897](https://github.com/snfx-johaver/Athena/commit/02e5897ea86c4c94d493fc21db3d10f003974629))

## [5.66.0](https://github.com/snfx-johaver/Athena/compare/v5.65.2...v5.66.0) (2026-11-26)


### Added

* **keeper:** project stock Knowledge metadata and repair AGE synchronization ([#400](https://github.com/snfx-johaver/Athena/issues/400)) ([65bbd9c](https://github.com/snfx-johaver/Athena/commit/65bbd9cecaca3913021aa1d93dbdedd4f7540e00))

## [5.65.2](https://github.com/snfx-johaver/Athena/compare/v5.65.1...v5.65.2) (2026-11-26)


### Fixed

* **frost:** clarify native display and task tool contracts ([#402](https://github.com/snfx-johaver/Athena/issues/402)) ([785cf4d](https://github.com/snfx-johaver/Athena/commit/785cf4d2f9c75c245a334ee3c3f193944c2fe7c0))

## [5.65.1](https://github.com/snfx-johaver/Athena/compare/v5.65.0...v5.65.1) (2026-11-26)


### Fixed

* **branding:** align Athena labels and seed editable starter content ([#401](https://github.com/snfx-johaver/Athena/issues/401)) ([1c6e67e](https://github.com/snfx-johaver/Athena/commit/1c6e67e3916feeb190960573c9900f7a425168f4))

## [5.65.0](https://github.com/snfx-johaver/Athena/compare/v5.64.7...v5.65.0) (2026-11-26)


### Added

* **dashboard:** add layouts and site-wide visual settings ([#396](https://github.com/snfx-johaver/Athena/issues/396)) ([24165c4](https://github.com/snfx-johaver/Athena/commit/24165c408e661e37f7a816b91f33e11d26fc46d9))

## [5.64.7](https://github.com/snfx-johaver/Athena/compare/v5.64.6...v5.64.7) (2026-11-25)


### Fixed

* **frost:** gate releases and publish approved hardening ([#394](https://github.com/snfx-johaver/Athena/issues/394)) ([563ebbd](https://github.com/snfx-johaver/Athena/commit/563ebbd5e11aeed3fd059eb4fa485f5645f1de69))
* **frost:** publish integrated native media and Architecture release ([9fa38a3](https://github.com/snfx-johaver/Athena/commit/9fa38a3a262626920fc30a2afb171d76ff875b86))

## [5.64.6](https://github.com/snfx-johaver/Athena/compare/v5.64.5...v5.64.6) (2026-11-24)


### Fixed

* **widgets:** restore motion and native metrics ([244ac06](https://github.com/snfx-johaver/Athena/commit/244ac06c407db1f7d0edf732abd2aea700d34f48))

## [5.64.5](https://github.com/snfx-johaver/Athena/compare/v5.64.4...v5.64.5) (2026-11-24)

## [5.64.4](https://github.com/snfx-johaver/Athena/compare/v5.64.3...v5.64.4) (2026-11-24)


### Fixed

* **openclaw:** retain bounded native discovery contracts inline ([#391](https://github.com/snfx-johaver/Athena/issues/391)) ([0c9099f](https://github.com/snfx-johaver/Athena/commit/0c9099f4e869de57c8268baf2561fa4ec2e40760))

## [5.64.3](https://github.com/snfx-johaver/Athena/compare/v5.64.2...v5.64.3) (2026-11-24)


### Fixed

* **openclaw:** qualify pinned profile before request extension ([#390](https://github.com/snfx-johaver/Athena/issues/390)) ([8a2be94](https://github.com/snfx-johaver/Athena/commit/8a2be944f8c528794ed2a918c98132fc556b71c6))

## [5.64.2](https://github.com/snfx-johaver/Athena/compare/v5.64.1...v5.64.2) (2026-11-24)


### Fixed

* **frost:** unify native presentation and bound tool context ([77744ce](https://github.com/snfx-johaver/Athena/commit/77744ce3172c5dca9eaee9d68d83db4d71e96d99))

## [5.64.1](https://github.com/snfx-johaver/Athena/compare/v5.64.0...v5.64.1) (2026-11-24)


### Fixed

* bound voice transcription and native request work ([3536828](https://github.com/snfx-johaver/Athena/commit/35368284f7f430578abdea2865cec261c471f75b))

## [5.64.0](https://github.com/snfx-johaver/Athena/compare/v5.63.0...v5.64.0) (2026-11-24)


### Added

* **architecture:** consolidate infrastructure actions and constraints ([11aebe2](https://github.com/snfx-johaver/Athena/commit/11aebe2bbae695cf9ac85494a25b885b9dd42c81))

## [5.63.0](https://github.com/snfx-johaver/Athena/compare/v5.62.2...v5.63.0) (2026-11-24)


### Added

* **social:** add opt-in shared LinkedIn connection ([daec26b](https://github.com/snfx-johaver/Athena/commit/daec26b0bfe919d43b98cee74bfbf43d2e71b39c))

## [5.62.2](https://github.com/snfx-johaver/Athena/compare/v5.62.1...v5.62.2) (2026-11-24)


### Fixed

* **social:** retain verified partial LinkedIn analytics ([a9f3f27](https://github.com/snfx-johaver/Athena/commit/a9f3f2721d4f984a334cc1693cca4a7ee256130c))

## [5.62.1](https://github.com/snfx-johaver/Athena/compare/v5.62.0...v5.62.1) (2026-11-24)


### Fixed

* **social:** correct LinkedIn analytics request records ([00cbce5](https://github.com/snfx-johaver/Athena/commit/00cbce523df844f0b2ee04bd4cc53475413a29e4))

## [5.62.0](https://github.com/snfx-johaver/Athena/compare/v5.61.1...v5.62.0) (2026-11-24)


### Added

* **ui:** combine Navigator, LinkedIn setup and particle-glow widgets ([233c95c](https://github.com/snfx-johaver/Athena/commit/233c95c4fad39319f830a62c396beaee3af55cc0))

## [5.61.1](https://github.com/snfx-johaver/Athena/compare/v5.61.0...v5.61.1) (2026-11-24)


### Fixed

* **lifecycle:** scope independent service pins to each operation ([0073304](https://github.com/snfx-johaver/Athena/commit/0073304502abbad75a3e6582d3d312c6e2e9e048))

## [5.61.0](https://github.com/snfx-johaver/Athena/compare/v5.60.7...v5.61.0) (2026-11-23)


### Added

* **ui:** combine Music catalogue, Stack Pulse and Navigator fixes ([c3b008b](https://github.com/snfx-johaver/Athena/commit/c3b008badd149beb9145775401526669cb2c2f2e))

## [5.60.7](https://github.com/snfx-johaver/Athena/compare/v5.60.6...v5.60.7) (2026-11-23)


### Fixed

* **ui:** remove redundant widget explanations ([#377](https://github.com/snfx-johaver/Athena/issues/377)) ([d8600ab](https://github.com/snfx-johaver/Athena/commit/d8600ab75860017044af25fdec0ffdae61098e95))
* **web:** isolate live camera video rate limits ([#378](https://github.com/snfx-johaver/Athena/issues/378)) ([1fe54ab](https://github.com/snfx-johaver/Athena/commit/1fe54ab2d82cd33b79e14f9478d768905f98ca00))

## [5.60.6](https://github.com/snfx-johaver/Athena/compare/v5.60.5...v5.60.6) (2026-11-23)

## [5.60.5](https://github.com/snfx-johaver/Athena/compare/v5.60.4...v5.60.5) (2026-11-23)


### Fixed

* **web:** keep page loading and sign-in available after API throttling ([#375](https://github.com/snfx-johaver/Athena/issues/375)) ([b9dfd42](https://github.com/snfx-johaver/Athena/commit/b9dfd422f9f154aa1459dc8ad6361a119f049d43))

## [5.60.4](https://github.com/snfx-johaver/Athena/compare/v5.60.3...v5.60.4) (2026-11-23)


### Fixed

* **navigator:** center icons within compact controls ([#374](https://github.com/snfx-johaver/Athena/issues/374)) ([39ce697](https://github.com/snfx-johaver/Athena/commit/39ce6977d4d2c473995423d5fd5b29f829ec03e3))

## [5.60.3](https://github.com/snfx-johaver/Athena/compare/v5.60.2...v5.60.3) (2026-11-23)


### Fixed

* **models:** enable confirmed deletion of unused Ollama tags ([4ed67ad](https://github.com/snfx-johaver/Athena/commit/4ed67ad773263af40835f37c69dacf5e40440272))

## [5.60.2](https://github.com/snfx-johaver/Athena/compare/v5.60.1...v5.60.2) (2026-11-23)


### Fixed

* **widgets:** compact controls and correct routing layouts ([#373](https://github.com/snfx-johaver/Athena/issues/373)) ([e1793af](https://github.com/snfx-johaver/Athena/commit/e1793afa4d8b2ebaf24c3ff4ae9a342bd99bb800))

## [5.60.1](https://github.com/snfx-johaver/Athena/compare/v5.60.0...v5.60.1) (2026-11-23)


### Fixed

* **widgets:** align compact controls and prevent mobile overlap ([#372](https://github.com/snfx-johaver/Athena/issues/372)) ([755b3fa](https://github.com/snfx-johaver/Athena/commit/755b3fac95d9e27c5a595b05b88172852afb8c6b))

## [5.60.0](https://github.com/snfx-johaver/Athena/compare/v5.59.1...v5.60.0) (2026-11-23)


### Added

* **navigator:** fix map defaults and pin saved locations ([04925cc](https://github.com/snfx-johaver/Athena/commit/04925cc4af4fd36eb312c975e6745c84f315cf14))

## [5.59.1](https://github.com/snfx-johaver/Athena/compare/v5.59.0...v5.59.1) (2026-11-23)


### Fixed

* **admin:** clarify module health and Social widget ownership ([#370](https://github.com/snfx-johaver/Athena/issues/370)) ([7f7e030](https://github.com/snfx-johaver/Athena/commit/7f7e0308bc1d2416a22b48a8e97054f569ecb3fa))

## [5.59.0](https://github.com/snfx-johaver/Athena/compare/v5.58.2...v5.59.0) (2026-11-23)


### Added

* **admin:** add graphical module cards ([43051fe](https://github.com/snfx-johaver/Athena/commit/43051fe333f8cee801b8086012b02c36c9d42139))

## [5.58.2](https://github.com/snfx-johaver/Athena/compare/v5.58.1...v5.58.2) (2026-11-23)


### Fixed

* **release:** preserve signed image identity across Docker stores ([#368](https://github.com/snfx-johaver/Athena/issues/368)) ([7d84f6e](https://github.com/snfx-johaver/Athena/commit/7d84f6e1ec95b2925edaab352342b7d590d4d0b2))

## [5.58.1](https://github.com/snfx-johaver/Athena/compare/v5.58.0...v5.58.1) (2026-11-23)


### Fixed

* **ci:** align disposable regression with optional modules ([#367](https://github.com/snfx-johaver/Athena/issues/367)) ([cab7440](https://github.com/snfx-johaver/Athena/commit/cab744061ce39c49d86cb66929ccc575488a0292))

## [5.58.0](https://github.com/snfx-johaver/Athena/compare/v5.57.3...v5.58.0) (2026-11-23)


### Added

* consolidate Athena modules and GitHub release distribution ([#366](https://github.com/snfx-johaver/Athena/issues/366)) ([f830095](https://github.com/snfx-johaver/Athena/commit/f8300957e283273c08fed5ca188c3c6b4c45fa16))

## [5.57.3](https://github.com/snfx-johaver/Athena/compare/v5.57.2...v5.57.3) (2026-11-20)


### Fixed

* **openclaw:** retain verified delegated replies on retirement ([#365](https://github.com/snfx-johaver/Athena/issues/365)) ([a7a73a7](https://github.com/snfx-johaver/Athena/commit/a7a73a784f9330d956f7122a4e8d7604eb1cb1bd))

## [5.57.2](https://github.com/snfx-johaver/Athena/compare/v5.57.1...v5.57.2) (2026-11-19)


### Fixed

* **frost:** stream native speech and preserve deployed Navigator baseline ([03583df](https://github.com/snfx-johaver/Athena/commit/03583df9dd4b4ef7105325ac741ed69d891b6605))

## [5.57.1](https://github.com/snfx-johaver/Athena/compare/v5.57.0...v5.57.1) (2026-11-19)


### Fixed

* **frost:** compact Navigator controls and use dark maps ([#359](https://github.com/snfx-johaver/Athena/issues/359)) ([404475a](https://github.com/snfx-johaver/Athena/commit/404475aee7e02a2f15992778c1aa3be9e570db6d))

## [5.57.0](https://github.com/snfx-johaver/Athena/compare/v5.56.1...v5.57.0) (2026-11-18)


### Added

* **frost:** add optional Navigator and reconcile native lifecycle ([#358](https://github.com/snfx-johaver/Athena/issues/358)) ([e1126e4](https://github.com/snfx-johaver/Athena/commit/e1126e488a2ec68993f435046c82f93353e2a442))

## [5.56.1](https://github.com/snfx-johaver/Athena/compare/v5.56.0...v5.56.1) (2026-11-15)


### Fixed

* **openclaw:** qualify native model readback and UniFi authority ([#357](https://github.com/snfx-johaver/Athena/issues/357)) ([44bfa64](https://github.com/snfx-johaver/Athena/commit/44bfa64825e7cd6dc1b469fc104d269a5d1ff5f9))

## [5.56.0](https://github.com/snfx-johaver/Athena/compare/v5.55.2...v5.56.0) (2026-11-14)


### Added

* **widgets:** add native dashboard control cards ([#353](https://github.com/snfx-johaver/Athena/issues/353)) ([6b87e0f](https://github.com/snfx-johaver/Athena/commit/6b87e0f4582e7154645c64a09f8a1dbb5d23a721))

## [5.55.2](https://github.com/snfx-johaver/Athena/compare/v5.55.1...v5.55.2) (2026-11-14)


### Documentation

* list browser install test in readme ([#356](https://github.com/snfx-johaver/Athena/issues/356)) ([943f375](https://github.com/snfx-johaver/Athena/commit/943f3750cb370a89981ad7334042107a67d5360d))

## [5.55.1](https://github.com/snfx-johaver/Athena/compare/v5.55.0...v5.55.1) (2026-11-14)


### Documentation

* list pinned browser installer regression ([#355](https://github.com/snfx-johaver/Athena/issues/355)) ([6bed8b6](https://github.com/snfx-johaver/Athena/commit/6bed8b6363aef6bdfa3758f95806aa463d108a7c))

## [5.55.0](https://github.com/snfx-johaver/Athena/compare/v5.54.7...v5.55.0) (2026-11-14)


### Added

* **openclaw:** qualify pinned 2026.11.3 native runtime ([#346](https://github.com/snfx-johaver/Athena/issues/346)) ([4d49969](https://github.com/snfx-johaver/Athena/commit/4d49969d2a8155de305988da18037eef420164b2))

## [5.54.7](https://github.com/snfx-johaver/Athena/compare/v5.54.6...v5.54.7) (2026-11-14)


### Fixed

* **tests:** restore release regression fixtures and selector parsing ([#354](https://github.com/snfx-johaver/Athena/issues/354)) ([84679e8](https://github.com/snfx-johaver/Athena/commit/84679e8bb1419c3c77d786eb1fb9063a69ff6e58))

## [5.54.6](https://github.com/snfx-johaver/Athena/compare/v5.54.5...v5.54.6) (2026-11-14)


### Fixed

* **boards:** consolidate actions and synchronize Architecture views ([#352](https://github.com/snfx-johaver/Athena/issues/352)) ([27d45f6](https://github.com/snfx-johaver/Athena/commit/27d45f67ee718cb5085375125552de1b1cf4b773))

## [5.54.5](https://github.com/snfx-johaver/Athena/compare/v5.54.4...v5.54.5) (2026-11-14)


### Fixed

* **models:** retire old Qwen selectors and require explicit browser model ([#343](https://github.com/snfx-johaver/Athena/issues/343)) ([58c7930](https://github.com/snfx-johaver/Athena/commit/58c793044422d9c58d410c855eb0171b4e2bfea5))

## [5.54.4](https://github.com/snfx-johaver/Athena/compare/v5.54.3...v5.54.4) (2026-11-14)


### Fixed

* **communications:** parse qualified WhatsApp status display ([#351](https://github.com/snfx-johaver/Athena/issues/351)) ([ca8a418](https://github.com/snfx-johaver/Athena/commit/ca8a4186da425ca05727d7101f935f017c458b9e))

## [5.54.3](https://github.com/snfx-johaver/Athena/compare/v5.54.2...v5.54.3) (2026-11-14)


### Fixed

* **communications:** use public SDK session binding for readiness ([#350](https://github.com/snfx-johaver/Athena/issues/350)) ([48470c7](https://github.com/snfx-johaver/Athena/commit/48470c7aa63e9e7ca4bf86bdced698f3fd8fbac7))

## [5.54.2](https://github.com/snfx-johaver/Athena/compare/v5.54.1...v5.54.2) (2026-11-14)


### Fixed

* **hearth:** expose safe WhatsApp connection readiness ([#349](https://github.com/snfx-johaver/Athena/issues/349)) ([7e06418](https://github.com/snfx-johaver/Athena/commit/7e064184b550f6dd4de2c90033d7cc51b4b76480))

## [5.54.1](https://github.com/snfx-johaver/Athena/compare/v5.54.0...v5.54.1) (2026-11-14)


### Fixed

* clarify widget layout locks and query exact-head Forge checks ([#348](https://github.com/snfx-johaver/Athena/issues/348)) ([867131a](https://github.com/snfx-johaver/Athena/commit/867131aee810973bfcbd1a56c5a2d0299fe3c0de))

## [5.54.0](https://github.com/snfx-johaver/Athena/compare/v5.53.0...v5.54.0) (2026-11-13)


### Added

* **boards:** ship portable onboarding and actionable agent widgets ([607e7cc](https://github.com/snfx-johaver/Athena/commit/607e7cc5b0a997c2dfcc2031edb47c880fb3c796))

## [5.53.0](https://github.com/snfx-johaver/Athena/compare/v5.52.37...v5.53.0) (2026-11-13)


### Added

* **auth:** add MFA passkeys recovery and scoped Copilot access ([#345](https://github.com/snfx-johaver/Athena/issues/345)) ([3afb3cb](https://github.com/snfx-johaver/Athena/commit/3afb3cb73dbeef54c79d85c3b19b409f93e1d29a))


### Documentation

* add AI-discoverable full-stack setup guide ([#344](https://github.com/snfx-johaver/Athena/issues/344)) ([188a253](https://github.com/snfx-johaver/Athena/commit/188a253e9afc0d36aa015a24044ceb06707e1495))

## [5.52.37](https://github.com/snfx-johaver/Athena/compare/v5.52.36...v5.52.37) (2026-11-13)

## [5.52.36] (2026-11-13)

### Fixed

* **media:** Compare saved and active policies by their values, not JSON object key order, including database-reordered schedule fields.

## [5.52.35](https://github.com/snfx-johaver/Athena/compare/v5.52.34...v5.52.35) (2026-11-13)

## [5.52.34] (2026-11-13)

### Added

* **media:** Admin-managed optional runtime deadlines and daily allowance, with pinned job limits and independent real-progress watchdogs.
* **media:** CPU HEVC HDR preserves original single-layer Dolby Vision P5/P8.1 metadata and frame timing in Matroska; copied tracks and review-before-acceptance remain mandatory.

### Clarified

* Daily allowance and elapsed runtime are operating choices, not measured Frost safety thresholds. Single-processor resource isolation remains unchanged.
* Full Dolby P4/P7 enhancement-layer encoding remains unsupported; no metadata-only workaround is presented as picture-correct conversion.

## [5.52.33](https://github.com/snfx-johaver/Athena/compare/v5.52.32...v5.52.33) (2026-11-13)


### Maintenance

* remove retired model references ([#342](https://github.com/snfx-johaver/Athena/issues/342)) ([d88824a](https://github.com/snfx-johaver/Athena/commit/d88824acd6c22dec4404246c6a844a7d09d023aa))

## [5.52.32](https://github.com/snfx-johaver/Athena/compare/v5.52.31...v5.52.32) (2026-11-12)

## [5.52.30](https://github.com/snfx-johaver/Athena/compare/v5.52.29...v5.52.30) (2026-11-12)


### Added

* **media:** restore durable bulk workflows and filesystem inventory ee6da96


### Fixed

* **media:** enforce qualified encoding bounds for CPU jobs 9f3bc08
* **media:** bind input snapshots, durable batch restarts and incremental scans to exact full-width NAS identities and nanosecond timestamps

## [5.52.29](https://github.com/snfx-johaver/Athena/compare/v5.52.28...v5.52.29) (2026-11-12)


### Fixed

* **media:** label conditional savings when SDR metadata is absent b471752

## [5.52.28](https://github.com/snfx-johaver/Athena/compare/v5.52.27...v5.52.28) (2026-11-12)


### Fixed

* **media:** compact library rows and show HEVC savings scenarios 06b69e3

## [5.52.27](https://github.com/snfx-johaver/Athena/compare/v5.52.26...v5.52.27) (2026-11-12)


### Added

* **architecture:** add guarded downloads and compact model manager 50a1089
* **infra:** package portable native Frost installations 93c60af
* integrate portable Frost installation packaging 7af16c7
* integrate protected on-demand Ollama model manager 392e976
* **media:** add demand-driven workbench foundation bb6c031
* **media:** add isolated on-demand processing and reviewed outputs 293a426
* **media:** expose authenticated processing and review endpoints b40f28b
* **media:** integrate native library and subtitle workbench tabs 40e1c0d


### Fixed

* **architecture:** protect effective website model assignments 2d25c7c
* **media:** abort failed snapshots and reject ambiguous episode evidence 134ea64
* **media:** align worker PID limits for Compose validation 2b7edc4
* **media:** pin acceptance staging before library writes bd54969
* **media:** qualify offline models and resource-safe processing af899d8
* sanitize site content and enforce session expiry 5f9499e
* **ui:** enlarge boards text and repair light-mode metrics d356220


### Documentation

* **media:** document verified offline translation archives a769b75


### Maintenance

* align integration source with sealed Council release bf876ae
* align security work with deployed baseline 8603c92
* integrate protected platform updates into Media candidate c29b9c4

## [5.52.26](https://github.com/snfx-johaver/Athena/compare/v5.52.25...v5.52.26) (2026-11-11)


### Added

* **boards:** redesign Council executive dashboards and action feedback bed6cac


### Fixed

* **boards:** require private canonical action identity 52f9400
* **boards:** restore canonical actions and scoped source evidence dc2b768
* **boards:** validate current evidence and retain integration coverage ca3a17a

## [5.52.25](https://github.com/snfx-johaver/Athena/compare/v5.52.24...v5.52.25) (2026-11-11)


### Added

* **media:** redesign main media as an executive workspace 5c44788


### Maintenance

* **media:** adopt qualified Ollama release baseline 4b53992

## [5.52.24](https://github.com/snfx-johaver/Athena/compare/v5.52.23...v5.52.24) (2026-11-11)


### Added

* **architecture:** add native Ollama model explorer 28dc1e6

## [5.52.23](https://github.com/snfx-johaver/Athena/compare/v5.52.22...v5.52.23) (2026-11-11)


### Fixed

* **curator:** persist observe actions and surface inline feedback 1a002b5

## [5.52.22](https://github.com/snfx-johaver/Athena/compare/v5.52.21...v5.52.22) (2026-11-11)

## [5.52.21](https://github.com/snfx-johaver/Athena/compare/v5.52.20...v5.52.21) (2026-11-11)


### Added

* **curator:** integrate download subtitle profile and indexer services f9bd0d3


### Fixed

* **curator:** enforce provider contracts and retain failed key edits 6b5d1ee
* **ui:** enlarge boards text and repair light-mode metrics 88f19e6

## [5.52.20](https://github.com/snfx-johaver/Athena/compare/v5.52.19...v5.52.20) (2026-11-11)


### Fixed

* **admin:** keep configuration and test status distinct 50e8b7c

## [5.52.19](https://github.com/snfx-johaver/Athena/compare/v5.52.18...v5.52.19) (2026-11-11)


### Fixed

* **admin:** show effective native connection state 9e0ca55

## [5.52.18](https://github.com/snfx-johaver/Athena/compare/v5.52.17...v5.52.18) (2026-11-11)


### Fixed

* **actions:** align operation approval across board consumers f83d78c


### Maintenance

* integrate immutable v5.52.17 baseline 6568d62

## [5.52.17](https://github.com/snfx-johaver/Athena/compare/v5.52.16...v5.52.17) (2026-11-11)


### Fixed

* **architecture:** isolate migrated native health bindings 7c60ee5

## [5.52.16](https://github.com/snfx-johaver/Athena/compare/v5.52.15...v5.52.16) (2026-11-11)


### Fixed

* **architecture:** project truthful health and freshness evidence 682e66c

## [5.52.15](https://github.com/snfx-johaver/Athena/compare/v5.52.14...v5.52.15) (2026-11-11)


### Added

* **curator:** consolidate live executive Media Pulse 6f114aa


### Fixed

* **widgets:** advance shared floating asset cache references f800e02
* **widgets:** stream cameras and resize detached markdown 8734cfb


### Maintenance

* integrate immutable v5.52.14 baseline 1f187fc
* reconcile previously merged widget branch 5f0a913

## [5.52.14](https://github.com/snfx-johaver/Athena/compare/v5.52.13...v5.52.14) (2026-11-11)


### Fixed

* **boards:** separate output catalogues from scheduler state 70d75c8

## [5.52.13](https://github.com/snfx-johaver/Athena/compare/v5.52.12...v5.52.13) (2026-11-11)


### Fixed

* **media:** use theme-aware separator poster surfaces edb82cb

## [5.52.12](https://github.com/snfx-johaver/Athena/compare/v5.52.11...v5.52.12) (2026-11-11)


### Fixed

* **insights:** cancel queued carousel snaps during initial navigation 45eefc2

## [5.52.11](https://github.com/snfx-johaver/Athena/compare/v5.52.10...v5.52.11) (2026-11-11)


### Fixed

* **insights:** retain deep-link alignment through layout refreshes 9536a92

## [5.52.10](https://github.com/snfx-johaver/Athena/compare/v5.52.9...v5.52.10) (2026-11-11)


### Fixed

* **linkedin:** clarify setup and restore Insights navigation a48dc4a

## [5.52.9](https://github.com/snfx-johaver/Athena/compare/v5.52.8...v5.52.9) (2026-11-11)


### Fixed

* **analytics:** add Google setup links and restore Insights deep links 59ed436

## [5.52.8](https://github.com/snfx-johaver/Athena/compare/v5.52.7...v5.52.8) (2026-11-11)


### Fixed

* **media:** reduce overview text by one point 2d909fe

## [5.52.7](https://github.com/snfx-johaver/Athena/compare/v5.52.6...v5.52.7) (2026-11-11)


### Fixed

* **media:** improve overview content readability ae3cb48

## [5.52.6](https://github.com/snfx-johaver/Athena/compare/v5.52.5...v5.52.6) (2026-11-11)


### Fixed

* **media:** compact playback control buttons 34339e0

## [5.52.5](https://github.com/snfx-johaver/Athena/compare/v5.52.4...v5.52.5) (2026-11-11)


### Fixed

* **todo:** compact list picker and task titles e311b34

## [5.52.4](https://github.com/snfx-johaver/Athena/compare/v5.52.3...v5.52.4) (2026-11-11)


### Fixed

* **frost:** apply user-facing relevance across replies 1276d3f
* **todo:** accept equivalent Graph pagination escaping a93419a
* **todo:** explain registration errors and refresh setup csrf 99da313
* **todo:** read omitted Graph checklist relationships a488fe1


### Documentation

* **frost:** consolidate native guidance ownership 1cf4ca6

## [5.52.3](https://github.com/snfx-johaver/Athena/compare/v5.52.2...v5.52.3) (2026-11-11)


### Fixed

* **widgets:** live cameras and detached Markdown resizing ([#341](https://github.com/snfx-johaver/Athena/issues/341)) ([bca89eb](https://github.com/snfx-johaver/Athena/commit/bca89eb96848909db250ab6f39fbb849315297b4))

## [5.52.2](https://github.com/snfx-johaver/Athena/compare/v5.52.1...v5.52.2) (2026-11-10)

## [5.52.1](https://github.com/snfx-johaver/Athena/compare/v5.52.0...v5.52.1) (2026-11-10)

## [5.52.0](https://github.com/snfx-johaver/Athena/compare/v5.51.0...v5.52.0) (2026-11-10)


### Added

* **frost:** Microsoft To Do and UniFi camera widgets ([#338](https://github.com/snfx-johaver/Athena/issues/338)) ([71fc7c3](https://github.com/snfx-johaver/Athena/commit/71fc7c3613bc08bb3f2ab6224dd023b01eb95ba2))

## [5.51.0](https://github.com/snfx-johaver/Athena/compare/v5.50.1...v5.51.0) (2026-11-10)


### Added

* **frost:** simplify Architecture and make Media activity actionable ([#337](https://github.com/snfx-johaver/Athena/issues/337)) ([94ecdda](https://github.com/snfx-johaver/Athena/commit/94ecdda6a3a386a9f6dfcd6620e377bcd0652cf9))

## [5.50.1](https://github.com/snfx-johaver/Athena/compare/v5.50.0...v5.50.1) (2026-11-10)


### Fixed

* **frost:** persist deployed browser voice and widget fixes ([#336](https://github.com/snfx-johaver/Athena/issues/336)) ([757d8ba](https://github.com/snfx-johaver/Athena/commit/757d8ba7f0f05a184b91e186b58e3f7ad0d54190))

## [5.50.0](https://github.com/snfx-johaver/Athena/compare/v5.49.1...v5.50.0) (2026-11-09)


### Added

* **whisper:** add pinned clean CUDA runtime ([#335](https://github.com/snfx-johaver/Athena/issues/335)) ([6285a29](https://github.com/snfx-johaver/Athena/commit/6285a297d0e16bc6e26e7579a55ac19a8d6b8c31))

## [5.49.1](https://github.com/snfx-johaver/Athena/compare/v5.49.0...v5.49.1) (2026-11-09)


### Documentation

* **openclaw:** align native guidance ownership ([#334](https://github.com/snfx-johaver/Athena/issues/334)) ([9d2cc67](https://github.com/snfx-johaver/Athena/commit/9d2cc6737e6bdc74f3194ed5641b2d038a898b06))

## [5.49.0](https://github.com/snfx-johaver/Athena/compare/v5.48.3...v5.49.0) (2026-11-09)


### Added

* **openclaw:** qualify 2026.11.2 runtime profile ([882b34a](https://github.com/snfx-johaver/Athena/commit/882b34ad9db4c0a391cac03c0bd657a7a15364c7))

## [5.48.3](https://github.com/snfx-johaver/Athena/compare/v5.48.2...v5.48.3) (2026-11-09)


### Fixed

* **frost:** migrate legacy Sonos widget layouts ([#332](https://github.com/snfx-johaver/Athena/issues/332)) ([7c9d7c0](https://github.com/snfx-johaver/Athena/commit/7c9d7c00aa1ecc78424f9d733ca5b1637653f9a2))

## [5.48.2](https://github.com/snfx-johaver/Athena/compare/v5.48.1...v5.48.2) (2026-11-08)


### Fixed

* **frost:** fit selected widget columns to available width ([#331](https://github.com/snfx-johaver/Athena/issues/331)) ([6b0c617](https://github.com/snfx-johaver/Athena/commit/6b0c6172b66cc59badb9e13046df0af41f176eae))

## [5.48.1](https://github.com/snfx-johaver/Athena/compare/v5.48.0...v5.48.1) (2026-11-08)

## [5.48.0](https://github.com/snfx-johaver/Athena/compare/v5.47.4...v5.48.0) (2026-11-08)


### Added

* **openclaw:** qualify 2026.11.1 runtime upgrade ([991fb06](https://github.com/snfx-johaver/Athena/commit/991fb06a68b6353ba10c0bd587222336a58ebab9))

## [5.47.4](https://github.com/snfx-johaver/Athena/compare/v5.47.3...v5.47.4) (2026-11-08)

## [5.47.3](https://github.com/snfx-johaver/Athena/compare/v5.47.2...v5.47.3) (2026-11-08)


### Fixed

* **frost:** honor widget column settings and widths ([#327](https://github.com/snfx-johaver/Athena/issues/327)) ([a86fa87](https://github.com/snfx-johaver/Athena/commit/a86fa87f032d66e7c77cd425315587bef09fea50))

## [5.47.2](https://github.com/snfx-johaver/Athena/compare/v5.47.1...v5.47.2) (2026-11-08)


### Fixed

* **openclaw:** preserve runner command environment ([c9b5f74](https://github.com/snfx-johaver/Athena/commit/c9b5f74b7f34880334bd3545bb7d4ca11417125c))
* **openclaw:** report safe gateway failure stages ([d2c7d4d](https://github.com/snfx-johaver/Athena/commit/d2c7d4d2c898f19b59044b0d93d91cee5884cb1d))
* **openclaw:** secure native gateway credential bridge ([0d99c55](https://github.com/snfx-johaver/Athena/commit/0d99c555df4864ea71ef0800f765753af4e0984a))
* **openclaw:** stage native runner outside tmpfs ([458cf75](https://github.com/snfx-johaver/Athena/commit/458cf75dfef55c5ad75f4c02dc893dcc89db6f3a))

## [5.47.1](https://github.com/snfx-johaver/Athena/compare/v5.47.0...v5.47.1) (2026-11-08)


### Fixed

* **frost:** center controls and preserve barge-in audio ([2cfa73e](https://github.com/snfx-johaver/Athena/commit/2cfa73e0cc62c90751cbf10093d08b4e73ad2325))

## [5.47.0](https://github.com/snfx-johaver/Athena/compare/v5.46.10...v5.47.0) (2026-11-07)


### Added

* **openclaw:** reduce repeated deferred tool calls ([#324](https://github.com/snfx-johaver/Athena/issues/324)) ([a994971](https://github.com/snfx-johaver/Athena/commit/a9949711c2f2dad6f25b232e6c709e934c6a6387))

## [5.46.10](https://github.com/snfx-johaver/Athena/compare/v5.46.9...v5.46.10) (2026-11-07)


### Maintenance

* distinguish native model progress from tool events ([#323](https://github.com/snfx-johaver/Athena/issues/323)) ([7d9d714](https://github.com/snfx-johaver/Athena/commit/7d9d714f279a365532d7cdc4584722cdf7f2639b))

## [5.46.9](https://github.com/snfx-johaver/Athena/compare/v5.46.8...v5.46.9) (2026-11-07)


### Fixed

* **test:** support lightweight release tags ([3943e84](https://github.com/snfx-johaver/Athena/commit/3943e8495c178edd8b72e1fb07117bccb263a1dd))

## [5.46.8](https://github.com/snfx-johaver/Athena/compare/v5.46.7...v5.46.8) (2026-11-07)


### Fixed

* **test:** document the app readiness suite ([b8a493f](https://github.com/snfx-johaver/Athena/commit/b8a493ff3df95a981b90c8725687e65021011de9))

## [5.46.7](https://github.com/snfx-johaver/Athena/compare/v5.46.3...v5.46.7) (2026-11-07)


### Fixed

* **deploy:** separate app readiness from native maintenance ([#320](https://github.com/snfx-johaver/Athena/issues/320)) ([365566c](https://github.com/snfx-johaver/Athena/commit/365566cf65520fefda1812ca15d79115f0d62191))

## [5.46.6](https://github.com/snfx-johaver/Athena/compare/v5.46.5...v5.46.6) (2026-11-07)


### Fixed

* **model-warmer:** bound stale residency recovery a0368aa

## [5.46.5](https://github.com/snfx-johaver/Athena/compare/v5.46.4...v5.46.5) (2026-11-06)


### Fixed

* **model-warmer:** cover cold runner startup c7ccba6


### Maintenance

* **release:** pin authorized 5.46.5 24d7fd1

## [5.46.4](https://github.com/snfx-johaver/Athena/compare/v5.46.3...v5.46.4) (2026-11-06)


### Performance

* **frost:** warm native primary and stream bounded answer deltas 04f09f4


### Maintenance

* **release:** pin authorized 5.46.4 build db2dde0

## [5.46.4](https://github.com/snfx-johaver/Athena/compare/v5.46.3...v5.46.4) (2026-11-06)

### Performance

* **frost:** warm the configured native primary only when absent and show bounded native answer deltas without replacing the final result

## [5.46.3](https://github.com/snfx-johaver/Athena/compare/v5.46.2...v5.46.3) (2026-11-06)


### Fixed

* **voice:** reject silent and unsupported-language speech before Agent dispatch ([6a85e36](https://github.com/snfx-johaver/Athena/commit/6a85e361b4ca50a7488db78582a85be7eddfaa61))

## [5.46.2](https://github.com/snfx-johaver/Athena/compare/v5.46.1...v5.46.2) (2026-11-02)


### Maintenance

* **deps:** refresh validated app and browser runtimes ([4163159](https://github.com/snfx-johaver/Athena/commit/4163159d2dd920bd8e28677ee3d987826c42b9b6))

## [5.46.1](https://github.com/snfx-johaver/Athena/compare/v5.46.0...v5.46.1) (2026-11-01)


### Fixed

* **browser:** discover native controls before checking desktop nodes ([3e22690](https://github.com/snfx-johaver/Athena/commit/3e22690888a74211767141e82c9dc04f9b465644))

## [5.46.0](https://github.com/snfx-johaver/Athena/compare/v5.45.0...v5.46.0) (2026-11-01)


### Added

* **music:** release unified native music controls ([4b7b072](https://github.com/snfx-johaver/Athena/commit/4b7b07235d25b08861829d0343fec193528ccd66))

## [5.45.0](https://github.com/snfx-johaver/Athena/compare/v5.44.1...v5.45.0) (2026-11-01)

### Added

* **music:** native Google Cast receivers and personal Spotify playlist/album browsing in one detachable Spotify card.

### Fixed

* **music:** apply slider volume directly and verify playback transfers and source stopping, including Sonos group safety.
* **frost:** align accessible icon controls across widgets and floating Browser/Markdown windows without heading overlap.
* **browser:** correct native click/typing invocation guidance and distinguish manual CAPTCHA verification from unsupported interaction.

## [5.44.1](https://github.com/snfx-johaver/Athena/compare/v5.44.0...v5.44.1) (2026-11-01)


### Fixed

* **music:** support both measured Spotify artwork CDNs ([5c832c3](https://github.com/snfx-johaver/Athena/commit/5c832c313252f551e2faa35a40ffc7540c6ef7e4))

## [5.44.0](https://github.com/snfx-johaver/Athena/compare/v5.43.0...v5.44.0) (2026-11-01)


### Added

* **frost:** polish music widgets with native album artwork ([ba3fa7e](https://github.com/snfx-johaver/Athena/commit/ba3fa7e8567db6d4446f21ee1fe3da03224a2c20))

## [5.43.0](https://github.com/snfx-johaver/Athena/compare/v5.42.1...v5.43.0) (2026-11-01)


### Added

* **frost:** add detachable native Sonos and Spotify widgets ([56f0c5d](https://github.com/snfx-johaver/Athena/commit/56f0c5d2511b245a0a8bb391ba4e0ea2b6aa2525))

## [5.42.1](https://github.com/snfx-johaver/Athena/compare/v5.42.0...v5.42.1) (2026-11-01)


### Fixed

* **frost:** align microphone mute contract with SVG icons ([94e90d2](https://github.com/snfx-johaver/Athena/commit/94e90d22fb2c856d7e10bb985922d9d723e11d19))

## [5.42.0](https://github.com/snfx-johaver/Athena/compare/v5.41.0...v5.42.0) (2026-11-01)


### Added

* **frost:** add native Markdown editor and fail-closed page visibility ([7f953d5](https://github.com/snfx-johaver/Athena/commit/7f953d57c1a26619da5de4c902730750343bafc0))

## [5.41.0](https://github.com/snfx-johaver/Athena/compare/v5.40.1...v5.41.0) (2026-10-31)


### Added

* **admin:** unify integration settings navigation ([#310](https://github.com/snfx-johaver/Athena/issues/310)) ([cfdbd61](https://github.com/snfx-johaver/Athena/commit/cfdbd61d5087547c4c868df413e1349cb24c1121))

## [5.40.1](https://github.com/snfx-johaver/Athena/compare/v5.40.0...v5.40.1) (2026-10-31)


### Fixed

* **social:** restore scheduler overview and centralize report access ([#309](https://github.com/snfx-johaver/Athena/issues/309)) ([adf36c0](https://github.com/snfx-johaver/Athena/commit/adf36c0488d7db15a977ce4875b4060ea23c4019))

## [5.40.0](https://github.com/snfx-johaver/Athena/compare/v5.39.3...v5.40.0) (2026-10-31)


### Added

* **social:** add LinkedIn and website insights dashboard ([#308](https://github.com/snfx-johaver/Athena/issues/308)) ([79a5724](https://github.com/snfx-johaver/Athena/commit/79a5724eeb46c68f1326419784f26f525b457d7b))

## [5.39.3](https://github.com/snfx-johaver/Athena/compare/v5.39.2...v5.39.3) (2026-10-30)


### Fixed

* require sustained sound before voice interruption ([#307](https://github.com/snfx-johaver/Athena/issues/307)) ([afa6285](https://github.com/snfx-johaver/Athena/commit/afa628585a40e0261d4e78f73a85bc5ebcbd5cf9))

## [5.39.2](https://github.com/snfx-johaver/Athena/compare/v5.39.1...v5.39.2) (2026-10-29)


### Fixed

* patch body-parser ([#306](https://github.com/snfx-johaver/Athena/issues/306)) ([d4982db](https://github.com/snfx-johaver/Athena/commit/d4982db073d5feb64205dab43a4e5f9a4414d749))

## [5.39.1](https://github.com/snfx-johaver/Athena/compare/v5.39.0...v5.39.1) (2026-10-29)


### Fixed

* **settings:** support explicit Hermes credential removal ([a631074](https://github.com/snfx-johaver/Athena/commit/a631074e6866ffd6290c13c5bf467d43113c48ea))

## [5.39.0](https://github.com/snfx-johaver/Athena/compare/v5.38.3...v5.39.0) (2026-10-29)


### Added

* **admin:** explain where each site metadata field appears ([#304](https://github.com/snfx-johaver/Athena/issues/304)) ([0a0f531](https://github.com/snfx-johaver/Athena/commit/0a0f531dcf161324ab56967196a564bf49e2a50f))

## [5.38.3](https://github.com/snfx-johaver/Athena/compare/v5.38.2...v5.38.3) (2026-10-28)

## [5.38.2](https://github.com/snfx-johaver/Athena/compare/v5.38.1...v5.38.2) (2026-10-28)

## [5.38.1](https://github.com/snfx-johaver/Athena/compare/v5.38.0...v5.38.1) (2026-10-28)


### Fixed

* **frost:** restore floating native browser ([#301](https://github.com/snfx-johaver/Athena/issues/301)) ([5984f86](https://github.com/snfx-johaver/Athena/commit/5984f861a5683296b0a3cf2235baa7114187abf5))

## [5.38.0](https://github.com/snfx-johaver/Athena/compare/v5.37.0...v5.38.0) (2026-10-28)


### Added

* **frost:** add widget search, activity controls, and native browser fixes ([#300](https://github.com/snfx-johaver/Athena/issues/300)) ([6be596f](https://github.com/snfx-johaver/Athena/commit/6be596f04b13a9652f3949601bcd4fd64358b6db))

## [5.37.0](https://github.com/snfx-johaver/Athena/compare/v5.36.3...v5.37.0) (2026-10-28)


### Added

* **frost:** collapse agent conversation groups ([#298](https://github.com/snfx-johaver/Athena/issues/298)) ([ff44ce9](https://github.com/snfx-johaver/Athena/commit/ff44ce9d59491a0c6735f39e46643373a38f5f27))


### Fixed

* **release:** honor only actual release trailers ([#299](https://github.com/snfx-johaver/Athena/issues/299)) ([1c978d1](https://github.com/snfx-johaver/Athena/commit/1c978d1d4429ddae736a863e379e189787f5035c))

## [5.36.3](https://github.com/snfx-johaver/Athena/compare/v5.36.1...v5.36.3) (2026-10-27)


### Fixed

* **platform:** align deployed login and configured-model support ([0f39618](https://github.com/snfx-johaver/Athena/commit/0f39618f51a276d64926812b1f656e9874e687ba))

## [5.36.1](https://github.com/snfx-johaver/Athena/compare/v5.36.0...v5.36.1) (2026-10-27)


### Performance

* **openclaw:** trim guidance and measure native turns ([#296](https://github.com/snfx-johaver/Athena/issues/296)) ([58db138](https://github.com/snfx-johaver/Athena/commit/58db1388af822524877465c61ccb8ec1c0745563))

## [5.36.0](https://github.com/snfx-johaver/Athena/compare/v5.35.2...v5.36.0) (2026-10-27)


### Added

* **accounts:** enumerate users and require private bootstrap rotation ([6023e00](https://github.com/snfx-johaver/Athena/commit/6023e0058f8b6767c9dfbc14512a0b220f282d69))
* **admin:** consolidate layout and theme settings ([e210add](https://github.com/snfx-johaver/Athena/commit/e210add2d122aaa88833c4a2f4b9dba9c3dfb422))
* **admin:** make site identity and home mappings instance-owned ([6c92e6b](https://github.com/snfx-johaver/Athena/commit/6c92e6bc75acd6915c2065d26d7c517202a1a15c))
* **admin:** manage native OpenClaw Copilot accounts ([d73a38b](https://github.com/snfx-johaver/Athena/commit/d73a38bd7e75e6fd11d34e9e7b73ee0da08681ad))
* **admin:** preview social images and simplify navigation ([d30ee5c](https://github.com/snfx-johaver/Athena/commit/d30ee5cab7bb19e4facb6731f5a34b0d3e885188))
* **agent:** add verified read-only infrastructure health facades ([5b3b917](https://github.com/snfx-johaver/Athena/commit/5b3b917052d8952d49e5b50ede8bef794560912e))
* **agent:** initialize scoped tools and enforce exact session caps ([a3b4a81](https://github.com/snfx-johaver/Athena/commit/a3b4a8151919a9ea8564c1ed1b5bdc59edd83b62))
* **agents:** align nexus and envoy ownership contracts ([f38a544](https://github.com/snfx-johaver/Athena/commit/f38a5449d825b84323cd6ef35937a9afb8d3bd0b))
* **agents:** describe bounded server-derived handoff grants ([c7b1faa](https://github.com/snfx-johaver/Athena/commit/c7b1faa2da9c77f32c20b8907c7e88bc831b8e9a))
* **agents:** dispatch bounded receipt-driven specialist handoffs ([6e757ff](https://github.com/snfx-johaver/Athena/commit/6e757ffdcca7ed8bf152cc2e9f67cf29640dc666))
* **agents:** mount lease-bound native envoy source route ([76ec844](https://github.com/snfx-johaver/Athena/commit/76ec844accd9f0c46bfcc432b0c3651f56945669))
* **agents:** package supported native envoy cutover ([c316c0b](https://github.com/snfx-johaver/Athena/commit/c316c0b30513b07e609a023b831a6892e331ab37))
* **agents:** stage bounded native envoy action source ([53c0f7e](https://github.com/snfx-johaver/Athena/commit/53c0f7ea206246ffd689270fb19925aae8fb4639))
* **ai:** wire authenticated Copilot subscription model selection ([5092df2](https://github.com/snfx-johaver/Athena/commit/5092df23eb5c5118ac5461286448c5c8c078d628))
* **architecture:** rebuild instance views from shared discovery snapshot ([3f25058](https://github.com/snfx-johaver/Athena/commit/3f250587e9f63c45df4d1093f9247163fe076b92))
* **athena:** isolate personal runtime defaults from fresh instances ([a576988](https://github.com/snfx-johaver/Athena/commit/a576988cc0705eac30a658f3238f0a48d2511b71))
* **boards:** persist generic roles publishing and history ([c73f2d9](https://github.com/snfx-johaver/Athena/commit/c73f2d92f1cce404b78b8567a43f60979b24b24d))
* **boards:** wire generic publishing and instance settings routes ([ae735e2](https://github.com/snfx-johaver/Athena/commit/ae735e2e07536c490884d86be2954f5318e92f25))
* **chat:** add on-demand native execution details ([2dffe6d](https://github.com/snfx-johaver/Athena/commit/2dffe6d32e67f875db6900e0ff6f8842be152e41))
* **envoy:** authenticate bounded draft execution and gate admission ([c64e813](https://github.com/snfx-johaver/Athena/commit/c64e813f1fc1f431877a985068a9e3b9e0fdc57f))
* **frost:** add audio mute and native thinking controls ([dd74103](https://github.com/snfx-johaver/Athena/commit/dd741032405ea122ecd813399018d436c0d6f7d7))
* **frost:** add compact presentation-only hologram ([1334aef](https://github.com/snfx-johaver/Athena/commit/1334aeff17ce22c100be04a66a67b656f8de57be))
* **frost:** add guarded native Agent origin ([edf386d](https://github.com/snfx-johaver/Athena/commit/edf386dab36fe1562d357b840e5be9a45bac220d))
* **frost:** add native admin and runtime presentation bridge ([53e8f59](https://github.com/snfx-johaver/Athena/commit/53e8f597a20591c0b16eaa9aa9bc1cb055dd702f))
* **frost:** add native widget source refresh and dismissal ([da6c1c5](https://github.com/snfx-johaver/Athena/commit/da6c1c5035983f4cc37c2ade6579462efdb60412))
* **frost:** add owner-bound native Browser window ([5312385](https://github.com/snfx-johaver/Athena/commit/53123854485e1c235998b155f50096309a26fc03))
* **frost:** add private Copilot subscription chat adapter ([b495066](https://github.com/snfx-johaver/Athena/commit/b4950662d61d7e1392ce422dcc1fcc010228d749))
* **frost:** align native automation outputs with Council boards ([18fc4e1](https://github.com/snfx-johaver/Athena/commit/18fc4e1f9c7b821dacb553b156877f941baa7e2d))
* **frost:** align native methods with target architecture ([dd43446](https://github.com/snfx-johaver/Athena/commit/dd43446fe384293f589018a6a8fc70200adbb91d))
* **frost:** align private memory and knowledge guidance with native architecture ([c940ca5](https://github.com/snfx-johaver/Athena/commit/c940ca5557e90c0cf900163de38c5b76779a45b8))
* **frost:** assemble complete native runtime candidate ([d6b674e](https://github.com/snfx-johaver/Athena/commit/d6b674e2a4d850bb3582b8a20821ab0edcf69bc0))
* **frost:** clear owner chat history and expose task cancellation ([4be8bdc](https://github.com/snfx-johaver/Athena/commit/4be8bdc0b2d49ef2e77c518b54917491b73720b4))
* **frost:** enforce native chat and ship OpenClaw policy sources ([647b34d](https://github.com/snfx-johaver/Athena/commit/647b34d69f936223bf51d570834bf9b36754ec47))
* **frost:** ground private questions in selective Keeper retrieval ([4f7daf5](https://github.com/snfx-johaver/Athena/commit/4f7daf5d9048af0a6d62c2254f57cd19ba037c86))
* **frost:** move private LinkedIn drafts to ENVOY OpenClaw ([b59485d](https://github.com/snfx-johaver/Athena/commit/b59485d8cf4b117225c05702449c8c580f9376a1))
* **frost:** polish reactive avatar and idle invitation ([e15a21f](https://github.com/snfx-johaver/Athena/commit/e15a21f7e39f33f271b160540cd4b153895e3234))
* **frost:** qualify native admission on authenticated hello ([3321fe8](https://github.com/snfx-johaver/Athena/commit/3321fe880befaa115d314c484968844e68ccbf19))
* **frost:** reconcile native approvals and delegated runs ([5c5e738](https://github.com/snfx-johaver/Athena/commit/5c5e738aaea232ef5aaecd908c91cdba00bdf964))
* **frost:** reflect native OpenClaw conversations by agent ([4cfafbf](https://github.com/snfx-johaver/Athena/commit/4cfafbfad875acbef60e4e034509e32c3b136b1e))
* **frost:** retain native continuation proof across recovery ([56b96e2](https://github.com/snfx-johaver/Athena/commit/56b96e29373854e480c81de911dc3b5f5b24e505))
* **frost:** scope Auto Local and Cloud model choices to conversations ([618a01c](https://github.com/snfx-johaver/Athena/commit/618a01cc386522c9e9fdc604fbd1edf948146b73))
* **frost:** select native OpenClaw subscription models ([7779139](https://github.com/snfx-johaver/Athena/commit/7779139e3b4dd3e577b9e3167a14d5baebe7bafa))
* **frost:** show evidence-backed agent handoff flow ([0431f00](https://github.com/snfx-johaver/Athena/commit/0431f00de42cccb6dcc4cc60cb0316f1f36c6324))
* **frost:** stage native identity and shared guidance rebuild ([3418008](https://github.com/snfx-johaver/Athena/commit/3418008286fd9e4472bf1241ffa4e1b71141b63a))
* **frost:** stage native integration reset and primary UniFi authority ([23076cc](https://github.com/snfx-johaver/Athena/commit/23076cce9c992ebee8d0d6cf1e7967b07d9b368a))
* **frost:** unify native composer with file attachments ([bf8311e](https://github.com/snfx-johaver/Athena/commit/bf8311efd4e301018f2673afa5bf004f8be2f2c9))
* **frost:** unify native main chat and voice entry ([56538dc](https://github.com/snfx-johaver/Athena/commit/56538dc6c6b2d68a2ae5e7743f2a9eba839afe42))
* **frost:** use official native conversational APIs ([e8ce515](https://github.com/snfx-johaver/Athena/commit/e8ce5154a392a31f5371012f4e61d8d981dcffe4))
* **frost:** wire bounded root handoffs and startup recovery ([f4e9ecd](https://github.com/snfx-johaver/Athena/commit/f4e9ecddd5a12d37c05d40f70d842f36ff30a12b))
* **frost:** wire native presentation and Keeper capabilities ([8c6b606](https://github.com/snfx-johaver/Athena/commit/8c6b606d039abe63635e2ce9156f186895fac9db))
* **grid:** integrate UniFi Network and Protect directly ([60dd3f6](https://github.com/snfx-johaver/Athena/commit/60dd3f6592c32e799655b9e18b6b029884409705))
* **grid:** refresh whole-stack inventory and Frost overview ([38d8a9b](https://github.com/snfx-johaver/Athena/commit/38d8a9b1fe2cc601442816bb5fa3eb0c37785ca5))
* **hub:** show person KPI and training overview ([bbb4c40](https://github.com/snfx-johaver/Athena/commit/bbb4c407a33de4d11b7294a9d43a7077712ef48b))
* **install:** ship portable Athena Compose with private core services ([fd83e29](https://github.com/snfx-johaver/Athena/commit/fd83e2930335f3478402b661b69309debcc9dc78))
* **instance:** add identity, design, and music settings ([b138c2e](https://github.com/snfx-johaver/Athena/commit/b138c2e57021446822081c7f472ef069766f78cd))
* **instance:** refine orbital Space theme ([5d175e8](https://github.com/snfx-johaver/Athena/commit/5d175e8b600283a9ea94585e962429587f734467))
* **inventory:** add native-owned credential setup and read bindings ([d47f768](https://github.com/snfx-johaver/Athena/commit/d47f76820590a087ff4da15a05752054a9ff639a))
* **keeper:** add isolated structured knowledge store ([9595519](https://github.com/snfx-johaver/Athena/commit/9595519804070f584b4403abf02f854281597b21))
* **keeper:** add typed ontology AGE and semantic retrieval ([6aaec4f](https://github.com/snfx-johaver/Athena/commit/6aaec4fcd31d91b47e159d3e9ec9ed8c63c9f65f))
* **keeper:** expose owner-bound native read tools ([6570415](https://github.com/snfx-johaver/Athena/commit/657041594a640d8c3d98b0ac221f925380052ae0))
* **keeper:** expose SQL-aligned OWL RDF ontology and SHACL shapes ([430a219](https://github.com/snfx-johaver/Athena/commit/430a219a49e737f32fd49bc08e6291145f532c4e))
* **keeper:** mount private native read bridge ([14f1467](https://github.com/snfx-johaver/Athena/commit/14f146771e640adfb8384be4cc89fa5d943f3ccd))
* **keeper:** prepare and reconcile fresh native source inventory ([b413a37](https://github.com/snfx-johaver/Athena/commit/b413a373f6c3de5f527d6176a0b6c00924bd447d))
* **keeper:** publish a daily current policy and guideline register ([06dafbd](https://github.com/snfx-johaver/Athena/commit/06dafbd26fc8629c214c12f94d7979268df0887a))
* **keeper:** reconcile native source inventory with provenance ([290c05d](https://github.com/snfx-johaver/Athena/commit/290c05dc99ac9fa320a96888b8dd27aaba092cd0))
* **keeper:** stage disabled UniFi refresh candidate ([3f5d419](https://github.com/snfx-johaver/Athena/commit/3f5d4195fa7a1339cc3f73cb47f5a27a7873fd98))
* **keeper:** support authenticated native operator invocations ([fd36b14](https://github.com/snfx-johaver/Athena/commit/fd36b14c5ad5f377dc0cddc9c50d9ac0af6d2609))
* **models:** add digital tree 3D asset ([2b669b4](https://github.com/snfx-johaver/Athena/commit/2b669b42bee6dda722c6ffb7af49c385581c750e))
* **models:** preserve golden-root tree materials ([24e0c26](https://github.com/snfx-johaver/Athena/commit/24e0c261411f17997638c817011a3bf4dfbcbfd9))
* **openclaw:** add lease-owned maintenance config transactions ([770c99f](https://github.com/snfx-johaver/Athena/commit/770c99f301f12a5369ef1bc5d5e6ddd81c1e0a00))
* **openclaw:** enable authorized Workshop candidate defaults ([b0fa5d7](https://github.com/snfx-johaver/Athena/commit/b0fa5d7a1c888aa95f14e4295236f626beeb1482))
* **openclaw:** qualify 2026.10.6 native runtime upgrade ([f7e717f](https://github.com/snfx-johaver/Athena/commit/f7e717f53ddb2987ddc5593dcb588aa56befbd41))
* **openclaw:** safe policy-violation diagnostic for deferred tool surface ([07a0673](https://github.com/snfx-johaver/Athena/commit/07a0673653026fbb8806f5fc1ab2b69fff908b0b))
* **openclaw:** wire HA setup and bounded WhatsApp candidate ([fbc87d8](https://github.com/snfx-johaver/Athena/commit/fbc87d88f3a770d454a34fa84d19092d04a8f4cc))
* **platform:** add managed installation and checkpointed updates ([65bc37c](https://github.com/snfx-johaver/Athena/commit/65bc37c26a53745af177dab13bac88a6326cd73b))
* **theme:** add animated scrolling Space galaxy ([fce0b1b](https://github.com/snfx-johaver/Athena/commit/fce0b1b62c0d6a1ec2afd28e3d5928b6dd72989f))
* **theme:** add custom assets and upright tree controls ([d0fe9a0](https://github.com/snfx-johaver/Athena/commit/d0fe9a05fd6e502ff0e46d932b6a6c5eeb90bc32))
* **theme:** add GAIA tree defaults ([2fb8058](https://github.com/snfx-johaver/Athena/commit/2fb8058d92298269821a20c89b557c8984788e49))
* **theme:** add Nature canopy and scrolling root journey ([8d6bb84](https://github.com/snfx-johaver/Athena/commit/8d6bb84fb2467de046605289ca92bd1482196280))
* **theme:** own model settings and assets per theme ([60f9ddc](https://github.com/snfx-johaver/Athena/commit/60f9ddc7e61c226707b5d8e7ea7760407a8b0660))
* **ui:** add subtle Code Rain background ([b10e209](https://github.com/snfx-johaver/Athena/commit/b10e2094016a67f8ef0c0edf21ca93a818b7efe5))
* **unifi:** add bounded native-approved network and camera controls ([b1a2f11](https://github.com/snfx-johaver/Athena/commit/b1a2f114f83db1ceb43d59fee4383a5657c20419))
* **unifi:** add O(1) counts-only per-run probe stats on success and failure ([ba41d61](https://github.com/snfx-johaver/Athena/commit/ba41d61e82cf4482505f31a5b189f7e54056e720))
* **updates:** support reviewed existing deployment recovery ([f124d55](https://github.com/snfx-johaver/Athena/commit/f124d55308378a62c82db7746e8b72890463758e))
* **writer:** configure isolated local model service in admin ([c7d9749](https://github.com/snfx-johaver/Athena/commit/c7d974914eca0fd3f4732cf2559908bcf93103c7))


### Fixed

* **actions:** retire stale work without replay or false cancellation ([5057010](https://github.com/snfx-johaver/Athena/commit/505701057da29c0a0d4aa011449921b25261025c))
* **admin:** consolidate colors and effects in Theme ([5353642](https://github.com/snfx-johaver/Athena/commit/5353642b88deae888cc3ef62476d30bb1fb41ac0))
* **admin:** group service probes under architecture discovery ([52dde39](https://github.com/snfx-johaver/Athena/commit/52dde39939401b63e2a99d56166a23b246903247))
* **admin:** measure database tables across schemas ([75b605d](https://github.com/snfx-johaver/Athena/commit/75b605d57956fb07aff2f1c3e1ae0d2aa4edc0b3))
* **admin:** prevent database table names overlapping row counts ([400267e](https://github.com/snfx-johaver/Athena/commit/400267ebde7c7892183d5574eab25e308e5f7ba3))
* **admin:** reconcile active speech controls and guard unloaded saves ([c212f70](https://github.com/snfx-johaver/Athena/commit/c212f7056b4eb0aae7caf3c28136741fa35fda13))
* **admin:** structured Updates table, spaced header badge, stable preflight readiness ([cde194e](https://github.com/snfx-johaver/Athena/commit/cde194e6c327c988ab74900aae63fd81c2ebda43))
* **agent:** avoid discovery when owning tools are already verified ([75ac6e8](https://github.com/snfx-johaver/Athena/commit/75ac6e8465f870f81f8215f3eed96951aaf2d2c7))
* **agent:** bind tool ownership CAS to session lifecycle ([9c063c0](https://github.com/snfx-johaver/Athena/commit/9c063c0222d3e82e3d6520b6b501c74bb8da3551))
* **agent:** distinguish approval and task cancellation ([101c601](https://github.com/snfx-johaver/Athena/commit/101c601b39347d7156c113487cc89b746ba15e60))
* **agent:** enforce and retain native capability scopes ([475e8b4](https://github.com/snfx-johaver/Athena/commit/475e8b48f3aaf4d49b71b5267720952312745681))
* **agent:** expose scoped policy admission failures truthfully ([6b69fa1](https://github.com/snfx-johaver/Athena/commit/6b69fa1eab6b7dff21918fb861c0761d1c5b578e))
* **agent:** infer bounded public research from native search intent ([69545e4](https://github.com/snfx-johaver/Athena/commit/69545e49eb17fc8dc46a029145aa37d6c52b7390))
* **agent:** isolate conversation callbacks and preserve result layout ([a04fe4d](https://github.com/snfx-johaver/Athena/commit/a04fe4d88cdbe9ba38650c09e297ba41e19ddf3c))
* **agent:** prepare fresh sessions before capability preflight ([ac31b0d](https://github.com/snfx-johaver/Athena/commit/ac31b0d78590dbe00d2be84077c55b2a835a70cf))
* **agent:** preserve observe routing for negated changes ([ccab3be](https://github.com/snfx-johaver/Athena/commit/ccab3be4fa8c69f4237ee57a16c50f5a593eb69a))
* **agent:** rebuild execution policy from explicit tool grants ([167b4da](https://github.com/snfx-johaver/Athena/commit/167b4da4f553b9e4743299fea3d5622fbb6ea882))
* **agent:** suspend stage deadlines during approval waits ([b7e6e93](https://github.com/snfx-johaver/Athena/commit/b7e6e93a26ee8b00318dba36a93e1975e3b681cf))
* **agent:** verify capabilities and bound runtime outcomes ([6a38549](https://github.com/snfx-johaver/Athena/commit/6a38549e0fef9d614138e321f82b685cc0ba8631))
* **agent:** verify device-bound tool restriction receipts ([c8b2106](https://github.com/snfx-johaver/Athena/commit/c8b2106c61c5b62a42771ff63d2cffe2df078e33))
* **ai:** align integrated outcome fixtures and shared stylesheet cache ([e87f8de](https://github.com/snfx-johaver/Athena/commit/e87f8de8cce03b2b37949027b37aec6b1f5e4dae))
* **ai:** constrain responses and verify publisher authority ([6f4fb66](https://github.com/snfx-johaver/Athena/commit/6f4fb66f2107240e3cf8e0f64693e40ed13f4570))
* **ai:** finish delegated turns and recover empty responses ([0e77742](https://github.com/snfx-johaver/Athena/commit/0e777425d58ef70e5d5d10a107317b5a60f69d77))
* **ai:** keep Copilot picker and voice model selection aligned ([9e1068b](https://github.com/snfx-johaver/Athena/commit/9e1068b8f9c2b5fd025572b9d44176790873e21e))
* **ai:** preserve specialist intent and authoritative routing ([2a41cd5](https://github.com/snfx-johaver/Athena/commit/2a41cd5b0ddaeae854b2b0f9c69ec2876a4a8415))
* **architecture:** refresh exact legacy documentation projections ([9bd9076](https://github.com/snfx-johaver/Athena/commit/9bd90760e316517484bb5ef45ff0183e81ae519c))
* **auth:** add scoped chat save rejection diagnostics ([5edae58](https://github.com/snfx-johaver/Athena/commit/5edae581a54177f4a4c35fd5c6170e4b1c4885ce))
* **avatar:** restore homepage size and centered mute ([73d2a0f](https://github.com/snfx-johaver/Athena/commit/73d2a0fda61bb70098e660398d264c77041a7d7e))
* **boards:** align publication domains and protect measured reports ([2dea756](https://github.com/snfx-johaver/Athena/commit/2dea756dddf513d024239831f86453bfb8996d0a))
* **boards:** block automatic reads from incomplete catalogues ([4c50baa](https://github.com/snfx-johaver/Athena/commit/4c50baa6f5e2bf0cbcfd2dda6280640e250f37b3))
* **boards:** expose missing sources and preserve measured zeroes ([c320a8d](https://github.com/snfx-johaver/Athena/commit/c320a8dd10e1291b71a1e01345d06df0b572a1ee))
* **boards:** ground widget and briefing summaries in pushed state ([7a0d71c](https://github.com/snfx-johaver/Athena/commit/7a0d71c8d1296dad9f1e791b8f2a1fb392127830))
* **boards:** include snapshot producer in production image ([e44a506](https://github.com/snfx-johaver/Athena/commit/e44a506d4f3cccefb049083c1cfa8386ce92e0e1))
* **boards:** keep download queues available when optional import state is omitted ([22e4d67](https://github.com/snfx-johaver/Athena/commit/22e4d67ef668e7e2f0b2fce606deea9c2913da5b))
* **boards:** qualify publication by independent source evidence ([b3a4d23](https://github.com/snfx-johaver/Athena/commit/b3a4d2388436c774f80e5938daac420dbd2d25d9))
* **boards:** restore concrete updates and live refresh ([3587785](https://github.com/snfx-johaver/Athena/commit/35877850cccc2ac4aa854670ef134f8195c0eb72))
* **boards:** reuse canonical board identity when opening widgets ([acfcac9](https://github.com/snfx-johaver/Athena/commit/acfcac95446d8cd547b09cd5dc96131ce4b884d9))
* **browser:** continue explicit browser-prefixed followups ([b2c11f8](https://github.com/snfx-johaver/Athena/commit/b2c11f896073c47f26bef7f66c7acee548fdb1a2))
* **browser:** isolate task replies by conversation generation ([4cf31bd](https://github.com/snfx-johaver/Athena/commit/4cf31bd206773fb736f47e55bb13bc1d408ccb30))
* **browser:** preserve terminal and manual navigation ownership ([446b638](https://github.com/snfx-johaver/Athena/commit/446b6387915a35684c4aa00acdfdceb179f32008))
* **browser:** preview typing approvals and honor denied turns ([2d682cd](https://github.com/snfx-johaver/Athena/commit/2d682cdb7c2d5b2fb3769444c3d9182d3740ecde))
* **browser:** reconcile integrated navigation cache and controls ([19457fa](https://github.com/snfx-johaver/Athena/commit/19457fab49d46c9fa5002108918d87b431ccd287))
* **browser:** restore DNS navigation and bound task planning ([e1c7491](https://github.com/snfx-johaver/Athena/commit/e1c74910310ad0e87ef08e34c020b5aadf6a9a66))
* **browser:** retain visible consent targets through approval ([70a199c](https://github.com/snfx-johaver/Athena/commit/70a199cb6d2a31d7d1a4a232e0419001a0ccfab4))
* **cache:** deliver task visibility and WhatsApp failure controls ([bba704d](https://github.com/snfx-johaver/Athena/commit/bba704dfde22d509fc8ba6e50c33d4d4d64017bc))
* **cache:** deliver the agent handoff flow module and styles ([1cb9ed1](https://github.com/snfx-johaver/Athena/commit/1cb9ed18ddc43b2abb0181102404b9f73c8e5aa9))
* **cache:** prevent immutable caching of HTML entrypoints ([fcc6b06](https://github.com/snfx-johaver/Athena/commit/fcc6b069eb385ea9c317c2685df83469208e0845))
* **cache:** refresh history controls and runtime UI assets ([5491ac6](https://github.com/snfx-johaver/Athena/commit/5491ac6ccffe6e7f81c263f4f13f6603223f9c13))
* **cache:** ship pending-run interruption to both Frost entrypoints ([05da309](https://github.com/snfx-johaver/Athena/commit/05da309ae21f7185bfb80ffe42c39ecf5e4b9dd5))
* **cache:** synchronize shared stylesheet reference ([8b97d89](https://github.com/snfx-johaver/Athena/commit/8b97d8929422b697249434ff0923c0e4dc04af5d))
* **chat:** compact direct MCP tool payload and defer heavy schemas to first use ([3573b1c](https://github.com/snfx-johaver/Athena/commit/3573b1c82cb2a1db5990f9080b56a8169fd504c6))
* **chat:** discard unsent draft after clearing history ([2c6d0d0](https://github.com/snfx-johaver/Athena/commit/2c6d0d0ec0bad6645e8c3d7e0d574618f5c609e5))
* **chat:** distinguish saved messages from list refresh failures ([18be02f](https://github.com/snfx-johaver/Athena/commit/18be02f7a2aa00a54e8e57867fc5c0f103068072))
* **chat:** enforce current-turn public-source restrictions ([6ce6340](https://github.com/snfx-johaver/Athena/commit/6ce6340fbc0a573c81de7d93a66d709a1a644c90))
* **chat:** give public research its own request path ([af28110](https://github.com/snfx-johaver/Athena/commit/af2811052348066d5f7c12eaad08dc40542da84f))
* **chat:** honor private MCP routes before web search ([43d87ad](https://github.com/snfx-johaver/Athena/commit/43d87adb07860c3118131582307ddb26234526f1))
* **chat:** instrument MCP transport lifecycle ([5c60ddd](https://github.com/snfx-johaver/Athena/commit/5c60ddd6aac0be53deb7b2f367f365fc1a5e05f7))
* **chat:** keep search excerpts below system policy ([3f121fb](https://github.com/snfx-johaver/Athena/commit/3f121fba3cdab71ee7283f01dfe165b762396e59))
* **chat:** preserve MCP synthesis stream outcomes ([339d39e](https://github.com/snfx-johaver/Athena/commit/339d39e2dc4334bfb04df440e6931ef57e03320d))
* **chat:** preserve schema literals and batch ordering in compact MCP payload ([cdea371](https://github.com/snfx-johaver/Athena/commit/cdea371182b77cf81412f0caeae628be9fbafd53))
* **chat:** recover unsupported index categories with bounded search ([5f86f73](https://github.com/snfx-johaver/Athena/commit/5f86f73f292e791f23f87be646c147e9449bd159))
* **chat:** report context overflow accurately ([2eb0adf](https://github.com/snfx-johaver/Athena/commit/2eb0adf29b05898598c19166890251104165cdf7))
* **chat:** require concrete evidence for routed private reads ([48637ae](https://github.com/snfx-johaver/Athena/commit/48637ae69771546cb2ac8ff57e2900a28588796c))
* **chat:** send argument-taking MCP tools by name and disclose definitions on first use ([1eab38e](https://github.com/snfx-johaver/Athena/commit/1eab38ed4994110de90e99af6b02ebcb93f0d3fa))
* **chat:** surface failed message saves without replay ([41e3795](https://github.com/snfx-johaver/Athena/commit/41e379530acbe7748371e117c45130ddd66eac5f))
* **chat:** teach and promote deferred MCP tool definitions ([95f8846](https://github.com/snfx-johaver/Athena/commit/95f88462fd6ecc9fc301df3329bb25eafd50e4b7))
* **chat:** validate routed read response payloads ([3523862](https://github.com/snfx-johaver/Athena/commit/35238626ea8f7cc8b69d2814fad41425beba9501))
* **contracts:** tolerate horizontal whitespace and CRLF around the receipt marker line ([1bf8b44](https://github.com/snfx-johaver/Athena/commit/1bf8b44d13751b8811d5b46faa6817a2a42bcee5))
* **copilot:** install native login trust certificates ([293f82c](https://github.com/snfx-johaver/Athena/commit/293f82cc31680a5317a413c6c2718a5aba6ecd6b))
* **deploy:** preserve workers during app-only cutovers ([9232231](https://github.com/snfx-johaver/Athena/commit/92322310d12cd308fdb3af41953051a5c33c35da))
* **editor:** restore browser globals and share avatar microphone control ([a8d973f](https://github.com/snfx-johaver/Athena/commit/a8d973f4ceef8ceca908b88b02177e3d331cca99))
* **envoy:** bind native agent entries and terminal draft outcomes ([8a5e296](https://github.com/snfx-johaver/Athena/commit/8a5e2960101343f2a6df4c9acbf134304717421a))
* **envoy:** bound original preview and reject body numbering ([b5361dd](https://github.com/snfx-johaver/Athena/commit/b5361dd88192bb1ad2a10aec5664b2e4b747d1d3))
* **envoy:** keep bounded draft preparation alive over HTTPS ([4ef9e2d](https://github.com/snfx-johaver/Athena/commit/4ef9e2d495399873c89ae13cc2b29c2e083891fd))
* **envoy:** monitor native caller when request signal is absent ([f73fd8b](https://github.com/snfx-johaver/Athena/commit/f73fd8bf61e12a4165cc4eb394d86ec1ab187311))
* **envoy:** preserve isolated completion diagnostics ([1713b97](https://github.com/snfx-johaver/Athena/commit/1713b9748d10f20813da00e78d15744e23dae8f2))
* **envoy:** request visible JSON without hidden reasoning ([3ab3859](https://github.com/snfx-johaver/Athena/commit/3ab38596afb6b660f9cfedf77b3b79015a8897a3))
* **envoy:** require direct diagnostic provenance ([5438414](https://github.com/snfx-johaver/Athena/commit/5438414692d7a5cf51f3449f4cefae06ed360307))
* **envoy:** validate bounded private preview evidence ([b0eca7d](https://github.com/snfx-johaver/Athena/commit/b0eca7d24b466d34b37cddee46facd492766521b))
* **fabric:** enforce routing-only roots and verified remote stops ([eaf36ff](https://github.com/snfx-johaver/Athena/commit/eaf36ffd3bc00ba825306bc0aba09d61e12cf228))
* **fabric:** enforce specialist receipt serialization at system boundary ([b2abe21](https://github.com/snfx-johaver/Athena/commit/b2abe217456540a9b86d25f392d85fa3cfb9cd6c))
* **frost:** admit bounded Forge planning handoffs ([4ba4fcc](https://github.com/snfx-johaver/Athena/commit/4ba4fcc6f4b9b57b67ba36dea039d62520d557d7))
* **frost:** advertise native approval reviewer capability ([9f32033](https://github.com/snfx-johaver/Athena/commit/9f320336dc7537d9fb5a7b13ecd1e3917397d480))
* **frost:** align architecture and recover native conversations ([1c88fd6](https://github.com/snfx-johaver/Athena/commit/1c88fd693d1e4705b8e0a2b48dd7b2c50de891cc))
* **frost:** align native controls activity and knowledge writes ([17eb226](https://github.com/snfx-johaver/Athena/commit/17eb2268246295f3f3f34d38a6f94a28868b6dc0))
* **frost:** align native replies with direct-first architecture ([67c0f83](https://github.com/snfx-johaver/Athena/commit/67c0f83ef564ec1aaf232df91292013fa00aba82))
* **frost:** align public persona with canonical identity and voice ([612fae5](https://github.com/snfx-johaver/Athena/commit/612fae56e9fc5d691194aa24208839f874632a7f))
* **frost:** align read routing and conversation policy ([26c62d4](https://github.com/snfx-johaver/Athena/commit/26c62d4fc952f7425e5e8ab4e9b5a215a3035e13))
* **frost:** anchor idle avatar and separate transcription pill ([aa0fa00](https://github.com/snfx-johaver/Athena/commit/aa0fa00fc09abcba9b417b08417d8be843de4bc0))
* **frost:** attest deferred tools against exact run policy ([d7ff9a1](https://github.com/snfx-johaver/Athena/commit/d7ff9a15b565d2894f79d6ebdc55b625608a572c))
* **frost:** bind explicit lead handoffs to routing-only execution ([11b43f2](https://github.com/snfx-johaver/Athena/commit/11b43f2d360d9d0c1eb678d8bed636a0b7ee1393))
* **frost:** cancel stale wake capture acquisition ([f7d91b9](https://github.com/snfx-johaver/Athena/commit/f7d91b9790c6ddc756c6f89b60170993b569a74f))
* **frost:** clamp GPU spectrum powers against precision overflow ([a81bf25](https://github.com/snfx-johaver/Athena/commit/a81bf25e8ee666abf740ab2ffe4944a98f05112a))
* **frost:** compact repeated handoff scope and report context overflow ([a47dd30](https://github.com/snfx-johaver/Athena/commit/a47dd30756c8c89b7ac4888a4341358fef895f6b))
* **frost:** constrain routing receipts with opt-in JSON schema ([6d8c866](https://github.com/snfx-johaver/Athena/commit/6d8c8665aca56d56cac954dd293ede612368fcf3))
* **frost:** default native conversation device storage ([d98ebe1](https://github.com/snfx-johaver/Athena/commit/d98ebe1b371780081dfa7e6e927d3e14b45892cc))
* **frost:** deliver and enroll history intent repair ([9da975e](https://github.com/snfx-johaver/Athena/commit/9da975ede98ee17c3d7a95dbed305fa482db216b))
* **frost:** deliver native widget task events to the browser ([7405324](https://github.com/snfx-johaver/Athena/commit/74053243f9b9235e16f8a7e2ef0f448255c3ba31))
* **frost:** dispose shared avatar audio with its panel ([748ad01](https://github.com/snfx-johaver/Athena/commit/748ad01b89c6a26e0e11aae3b8895eec57346f21))
* **frost:** distinguish native browser readiness from inspection ([42dba9c](https://github.com/snfx-johaver/Athena/commit/42dba9ce283f71df3c6d4cd52dfad3258aa94906))
* **frost:** distinguish native replies from execution outcomes ([1b92cc1](https://github.com/snfx-johaver/Athena/commit/1b92cc1f0f0e1c8980b5dba453914b7542200471))
* **frost:** distinguish transcript recall from memory-file search ([86179f6](https://github.com/snfx-johaver/Athena/commit/86179f69c63568a7dd2bad85040b30d220d3c45a))
* **frost:** drive hologram from measured input and playback ([80d6409](https://github.com/snfx-johaver/Athena/commit/80d6409c93259cf80a531b092aae9cd351159ae2))
* **frost:** enlarge and animate cyan hologram ([f57b5c3](https://github.com/snfx-johaver/Athena/commit/f57b5c373b4853228143f3bdfaa9fcad42d1ba12))
* **frost:** explicitly label composer controls ([a5ba521](https://github.com/snfx-johaver/Athena/commit/a5ba52144fc93e8daaec3ae489827cf7470334fa))
* **frost:** fence chat history callbacks by latest intent ([ffc6267](https://github.com/snfx-johaver/Athena/commit/ffc626711d74d050bb59b8dcf8991d24ad0d1ac0))
* **frost:** generate secure native turn IDs on HTTP origins ([eb4d4a9](https://github.com/snfx-johaver/Athena/commit/eb4d4a9e43449f0e511ba7d3b899205b4c994e7b))
* **frost:** honor native widget invocation context ([b65e181](https://github.com/snfx-johaver/Athena/commit/b65e1817f9d6edcee135ac666d8889472105e670))
* **frost:** invalidate cached recovery scripts on both entrypoints ([214bc40](https://github.com/snfx-johaver/Athena/commit/214bc40f75b7906beb52b652b85ecbf9b4c4bbf1))
* **frost:** keep private message reads out of web search ([5d49f81](https://github.com/snfx-johaver/Athena/commit/5d49f81e0a7ccc7361dc074dd0e27cf92c30c579))
* **frost:** keep shared microphone control visible on standalone page ([00d152f](https://github.com/snfx-johaver/Athena/commit/00d152fb4f1b68415361e13b31738edee07c8dc4))
* **frost:** keep simple replies on bounded local routes ([af0cc86](https://github.com/snfx-johaver/Athena/commit/af0cc86304e661ba5fd65e060d86f802f91d3efc))
* **frost:** label root tasks without implying specialist delegation ([9c672e0](https://github.com/snfx-johaver/Athena/commit/9c672e082b7a86272f28644cd10af48644a0a260))
* **frost:** let native defaults own ordinary turn routing ([a8f79d0](https://github.com/snfx-johaver/Athena/commit/a8f79d01f7c45ac1d890dad60b1c2322616bf692))
* **frost:** persist authoritative native root answers ([76186cd](https://github.com/snfx-johaver/Athena/commit/76186cd27564d9692d4029028e2c506e5e280803))
* **frost:** persist missing board source checksums ([d4ac202](https://github.com/snfx-johaver/Athena/commit/d4ac202c1f48401c6c2fa60e5161a245bb045bb6))
* **frost:** pin reviewed plugins to versioned candidate paths ([868264f](https://github.com/snfx-johaver/Athena/commit/868264f6f87cc6e6c5600fa6c136c9b811991ce2))
* **frost:** preserve actionable native cancellation diagnostics ([c5b5d5c](https://github.com/snfx-johaver/Athena/commit/c5b5d5cbacd0fb3e9828738c750f62747b067056))
* **frost:** preserve avatar fallback and stacked chat space ([a00ad21](https://github.com/snfx-johaver/Athena/commit/a00ad214b808dd0ca29e90a6cbe1c93dca445609))
* **frost:** preserve chat state hooks after avatar replacement ([873c295](https://github.com/snfx-johaver/Athena/commit/873c2953311fbbb8c1e9a22bde54e1e28d9ffed3))
* **frost:** preserve concurrent native turn idempotency ([01fb0ae](https://github.com/snfx-johaver/Athena/commit/01fb0ae5903aae9c2064bdb98158dbe69ace1e22))
* **frost:** preserve Council board grouping and exact readback ([87114b8](https://github.com/snfx-johaver/Athena/commit/87114b8f2787cdcde0ed4992a32026c541831517))
* **frost:** preserve explicit read-only message constraints ([df5b0f3](https://github.com/snfx-johaver/Athena/commit/df5b0f3fb82a07ad7137fd586ffba81414f6b894))
* **frost:** preserve grouped widgets beside ungrouped boards ([39ddfe2](https://github.com/snfx-johaver/Athena/commit/39ddfe2ad28f25ceab83a9b4bff459d12ec3c1d7))
* **frost:** preserve main native account storage ([1e1103e](https://github.com/snfx-johaver/Athena/commit/1e1103e44ed089be5dfee7328dc7fa61688f0247))
* **frost:** preserve other widget placement on native dismiss ([21fa9aa](https://github.com/snfx-johaver/Athena/commit/21fa9aa960fb55c8b14f01afe9da0ac4148efbfb))
* **frost:** preserve yielded roots and verify durable continuations ([9f339de](https://github.com/snfx-johaver/Athena/commit/9f339de9ac3315b1e7d2c45cd86ae9ff52721ec1))
* **frost:** recognize addressed handoff requests as root delegation ([18f57e5](https://github.com/snfx-johaver/Athena/commit/18f57e564c95aa0d65e607ca0fd0a852a8c3da6e))
* **frost:** recognize bounded something about yourself requests ([3487ef7](https://github.com/snfx-johaver/Athena/commit/3487ef72dd0c32515ad57a0331f90317ec0adaf3))
* **frost:** reconcile exact native cancellation lifecycle ([0733e5c](https://github.com/snfx-johaver/Athena/commit/0733e5c8e11a9e1bfdd19d376002608874410117))
* **frost:** reconcile native metadata without model input ([707fc12](https://github.com/snfx-johaver/Athena/commit/707fc12171cdb38473426ec4ad89fdb2dc3b5292))
* **frost:** recover exact native cancellations before admission ([7f0847e](https://github.com/snfx-johaver/Athena/commit/7f0847e3bd6344fc320bc2505b7d4598c4d1c2fb))
* **frost:** refresh native model integration browser assets ([de80150](https://github.com/snfx-johaver/Athena/commit/de8015074424ac8495e8df25c96c3e4afbe0f2cd))
* **frost:** reject redacted runtime candidate inputs ([1891b03](https://github.com/snfx-johaver/Athena/commit/1891b0376762cedfcd087583aa93ffef696d749b))
* **frost:** remove unnecessary native capability restrictions ([248d77a](https://github.com/snfx-johaver/Athena/commit/248d77a202bd5f76180181852c4dcc73628ef1ef))
* **frost:** render native reply recovery without descendant claims ([9c703ba](https://github.com/snfx-johaver/Athena/commit/9c703bad453770fc214c89306615d61823670344))
* **frost:** repair weather, follow-ups and task history clearing ([d0d6fe6](https://github.com/snfx-johaver/Athena/commit/d0d6fe6312be47e6b2f253bce7f3c6d547e26f3d))
* **frost:** report unavailable capture instead of latching armed ([58b94a1](https://github.com/snfx-johaver/Athena/commit/58b94a1618aedf69854aef8d83d296763f64faec))
* **frost:** require explicit absent native session metadata ([6a8a4c3](https://github.com/snfx-johaver/Athena/commit/6a8a4c398575ffc48edfab061e4916a36edd3036))
* **frost:** require message reads and repair task CSRF dispatch ([90028ec](https://github.com/snfx-johaver/Athena/commit/90028ec9810ba36a26ab467077f5a1a0da3f35d5))
* **frost:** resample local XTTS audio for browser relay ([1d22625](https://github.com/snfx-johaver/Athena/commit/1d2262562ddfd20314075a4e1a77f4e9bc0ddffa))
* **frost:** resolve conversational turns before bounded delegation ([063c59b](https://github.com/snfx-johaver/Athena/commit/063c59b88bf748b40569b3403b33d49a899656ad))
* **frost:** restore luminous avatar and verify explicit GPU framebuffer ([efb12ce](https://github.com/snfx-johaver/Athena/commit/efb12ce48d8956ecf3a5dd2b4a682d05d4c91307))
* **frost:** restore native widgets startup and browser controls ([6a24643](https://github.com/snfx-johaver/Athena/commit/6a24643126e5664f3f4ec09b6a7a1b07961505e3))
* **frost:** restore observed journeys and stabilize wake presentation ([325ef3b](https://github.com/snfx-johaver/Athena/commit/325ef3b2d2106233c26ca3ff56f944d482991cac))
* **frost:** restore spoken replies and stable avatar controls ([de5ae22](https://github.com/snfx-johaver/Athena/commit/de5ae2204e467512e78347067a0b110f4cc63b11))
* **frost:** restore truthful task and turn visibility ([2cfe3e2](https://github.com/snfx-johaver/Athena/commit/2cfe3e2c9172f7075998b980a5b0edf23f4b2b8e))
* **frost:** retain cancellation evidence beyond native cache TTL ([9c04984](https://github.com/snfx-johaver/Athena/commit/9c04984d374a37f4a1f4a599bbe11394163a9e06))
* **frost:** retain failed native roots through reconciliation ([b4b4648](https://github.com/snfx-johaver/Athena/commit/b4b46487043e9dd703b088848ca7f10be53742fe))
* **frost:** retain native terminal receipts for exact recovery ([43ada0b](https://github.com/snfx-johaver/Athena/commit/43ada0bd7a0c7c33d2a1c0cc5d6e49c697f438d8))
* **frost:** retire legacy policy knowledge in native target ([6f9a70b](https://github.com/snfx-johaver/Athena/commit/6f9a70b144735225ced9a1a0dd4b7f51272eb25f))
* **frost:** route bound legacy snapshots to native metadata reader ([c01e521](https://github.com/snfx-johaver/Athena/commit/c01e5215a99f696b1f817971eae901ecb44ed3cb))
* **frost:** route explicit native models without local inference ([22442b2](https://github.com/snfx-johaver/Athena/commit/22442b2837f29306c9a7b13b5b524ef88e2eb690))
* **frost:** route tasks from explicit delegation intent ([5a8a121](https://github.com/snfx-johaver/Athena/commit/5a8a12120633553bd987e698079c046a88f26b85))
* **frost:** route WhatsApp reads with bounded evidence recovery ([91b36f8](https://github.com/snfx-johaver/Athena/commit/91b36f8e3e5a181d3919bb654a585cabc378868c))
* **frost:** separate native discovery from bounded tool surfaces ([c36bbcc](https://github.com/snfx-johaver/Athena/commit/c36bbccade2cf2e91c2fe35f36cb80654b050086))
* **frost:** share avatar rendering across chat and launcher ([5aed8c1](https://github.com/snfx-johaver/Athena/commit/5aed8c1019b329d87d6e9ecc09f506ad0f8ad459))
* **frost:** stabilize ring contours and repeat idle invitation ([3ec200a](https://github.com/snfx-johaver/Athena/commit/3ec200ad73ae28382df616d54548faf829e87de6))
* **frost:** strengthen idle invitation without moving history ([3293162](https://github.com/snfx-johaver/Athena/commit/3293162b062ec7958bc360b6e6fda6a6432fbc40))
* **frost:** surface native tool failures and dedupe widget intents ([dd25b75](https://github.com/snfx-johaver/Athena/commit/dd25b7535f64867eec7494a9d2c381a42f876760))
* **frost:** use original chat hologram on both surfaces ([b97f184](https://github.com/snfx-johaver/Athena/commit/b97f1842a4214bd70247ef79974158b4f45cc6a9))
* **grid:** align architecture maps with runtime ownership ([eecf5fd](https://github.com/snfx-johaver/Athena/commit/eecf5fdabdb20adfb5b7febe951e35fe7ce04a69))
* **grid:** pass owning tool prefixes to the OpenClaw preflight for UniFi ([0f6f61c](https://github.com/snfx-johaver/Athena/commit/0f6f61cfe764673fd9145878de8d9f7182975032))
* **grid:** preserve included plugin configuration in cutover helper ([45ee1c9](https://github.com/snfx-johaver/Athena/commit/45ee1c927c4ff58cc8bfa738053d8272d174612d))
* **grid:** route UniFi requests to the direct GRID route in agent mode ([21ce138](https://github.com/snfx-johaver/Athena/commit/21ce13820f6eaf3023f58d1fb9988aaef4688ae3))
* **install:** preserve app-readable status under private umask ([0e13955](https://github.com/snfx-johaver/Athena/commit/0e13955e7ef90944d30952b9b0daa4f77cf838c8))
* **instance:** enroll settings schema and permit clean PostgreSQL startup ([5e20db8](https://github.com/snfx-johaver/Athena/commit/5e20db8c5f4d4b720bcb289d5b3e0b197783356d))
* **instance:** preserve Frost accent and test routes ([8f90e6f](https://github.com/snfx-johaver/Athena/commit/8f90e6f714d47ac51f05364866c6659c7d192450))
* keep installed instance data out of source control ([05aec7f](https://github.com/snfx-johaver/Athena/commit/05aec7f2e59c40e45f5ccb1f6274abb719cbd3bb))
* **keeper:** align native traversal with supported graph directions ([a785062](https://github.com/snfx-johaver/Athena/commit/a7850620f6ce94f566e641a558f08df1f5804d9a))
* **keeper:** qualify composed reads and compatible image ([4058005](https://github.com/snfx-johaver/Athena/commit/405800547f70fdaf02596f09b92059b1b35d1060))
* **keeper:** redact native helper process failures ([bf4d966](https://github.com/snfx-johaver/Athena/commit/bf4d966566cfa71340490fd9ddd09dbdb2078700))
* **keeper:** validate native invoke envelope and diagnostics ([01a7e69](https://github.com/snfx-johaver/Athena/commit/01a7e6957a06fd9e2b30e45055e6b0e100d12bce))
* **keeper:** verify explicit inventory location relationships ([0333341](https://github.com/snfx-johaver/Athena/commit/0333341d39c94ff8aed6d28cd90eaf2d8a3c4a83))
* **mcp:** diagnose routed read rounds without private content ([d8b9293](https://github.com/snfx-johaver/Athena/commit/d8b929343e74023f230baaffdc6b368103562e5c))
* **mcp:** propagate request cancellation through tool execution ([fac3bb5](https://github.com/snfx-johaver/Athena/commit/fac3bb5ce414f62c7af35a0ab11f0b8ed63c1f55))
* **native:** retain private task continuity without replay ([1c8b300](https://github.com/snfx-johaver/Athena/commit/1c8b300180258742f9a2c1979bb20b229f42b0c6))
* **onedrive:** ground root routing in existing read grants ([5a0dd1d](https://github.com/snfx-johaver/Athena/commit/5a0dd1d986aa8b3040bdd7bf023b21729501caf0))
* **openclaw:** bind audit status to accepted identity ([213bb62](https://github.com/snfx-johaver/Athena/commit/213bb62ad24658e48127fdd2b4d268667c60efc5))
* **openclaw:** bind WhatsApp context to exact chat ([1c49dfb](https://github.com/snfx-johaver/Athena/commit/1c49dfb43bee81feaa185fbf96a94b9ffd583b83))
* **openclaw:** classify exact budget rejection as context overflow ([5467dc4](https://github.com/snfx-johaver/Athena/commit/5467dc4d2bd5ae69f5c18d606227b744011bf1a3))
* **openclaw:** confirm native deny only from the terminal record ([323b665](https://github.com/snfx-johaver/Athena/commit/323b6659808e74e2175959ddda1200eeac8a451c))
* **openclaw:** correlate and constrain policy diagnostic fields ([6ec3c68](https://github.com/snfx-johaver/Athena/commit/6ec3c68abce5e23e5cf5e1fcf98a410992b48dd4))
* **openclaw:** declare plugin-approvals cap on native runs ([59778e7](https://github.com/snfx-johaver/Athena/commit/59778e717fa72b86d075c7595269b7135e059649))
* **openclaw:** deduplicate identical deferred result projections ([15862a3](https://github.com/snfx-johaver/Athena/commit/15862a34cc71a256f860a4f500f7d67558b30228))
* **openclaw:** drop default markers from native candidate and record SDK acceptance ([a428994](https://github.com/snfx-johaver/Athena/commit/a428994b18daa2d0e3077a0fab29d6c92949c4bc))
* **openclaw:** enforce native deferred tool envelopes ([45925f4](https://github.com/snfx-johaver/Athena/commit/45925f4f519c1518ad765e7048e2dcc4384d37b9))
* **openclaw:** explain deferred recovery on unknown direct calls ([55dd0f2](https://github.com/snfx-johaver/Athena/commit/55dd0f2d7507b2893345f5cd6355f63ee90cd0ff))
* **openclaw:** expose bounded tool audit status and identity ([27cfc40](https://github.com/snfx-johaver/Athena/commit/27cfc40cea0f08be4e9ab1a7aa34df8b977c63e5))
* **openclaw:** ignore item-stream presentation of deferred controls ([13b8ede](https://github.com/snfx-johaver/Athena/commit/13b8ede862d549350618da20716b62e84c08c51e))
* **openclaw:** ignore item-stream presentation under exact surface policy ([c825d1d](https://github.com/snfx-johaver/Athena/commit/c825d1dbdc986289650c3d3a26ae904088d5151b))
* **openclaw:** keep a single tool-event dedupe initializer ([57c4dcb](https://github.com/snfx-johaver/Athena/commit/57c4dcbb86302641187c3415b9df9408ff72db98))
* **openclaw:** migrate specialist search permissions to native provider ([9f5b1fe](https://github.com/snfx-johaver/Athena/commit/9f5b1fe801fa8dc202b1da7dc1b8f1d046085419))
* **openclaw:** persist admitted agent authority in pinned build ([c16a59f](https://github.com/snfx-johaver/Athena/commit/c16a59fca2ac59a07176b58694069b9081794303))
* **openclaw:** prepare pinned native WhatsApp distribution ([9e3dbb5](https://github.com/snfx-johaver/Athena/commit/9e3dbb5787acbe6d8b6b919d55efd568a8298de9))
* **openclaw:** preserve exact WhatsApp replies and bounded search ([812f4ce](https://github.com/snfx-johaver/Athena/commit/812f4ce0f77ee2c795a435d021b7f6d007b09df3))
* **openclaw:** preserve explicit compaction thinking off ([ef88589](https://github.com/snfx-johaver/Athena/commit/ef88589656e5d880a705d45e96ce3e8b550e7bb3))
* **openclaw:** preserve legacy events on invalid audit metadata ([afca67d](https://github.com/snfx-johaver/Athena/commit/afca67d67baabc2971c36df5bea7a9d2f7813d0a))
* **openclaw:** preserve linked HA and group message support ([7fc17db](https://github.com/snfx-johaver/Athena/commit/7fc17dbe4ef7f6da7eb97599af870e5653df412f))
* **openclaw:** preserve native capability controls during rebuild ([9eeb67f](https://github.com/snfx-johaver/Athena/commit/9eeb67f939e52b3eed5b5d4b3ec1038759766194))
* **openclaw:** preserve native Microsoft contacts action grants ([d72f1b6](https://github.com/snfx-johaver/Athena/commit/d72f1b657f199f9b9492353fbd0fde69aae9ba65))
* **openclaw:** prevent direct deferred publisher calls ([43c90d9](https://github.com/snfx-johaver/Athena/commit/43c90d9efed0c2fa02a79c0415b927cf4bbf6ad9))
* **openclaw:** prioritize exact deferred MCP operation searches ([6b9cc68](https://github.com/snfx-johaver/Athena/commit/6b9cc6876d1899510d3dabd750207b65428cae3e))
* **openclaw:** provision native Chromium image prerequisite ([d60bd03](https://github.com/snfx-johaver/Athena/commit/d60bd03812a7759248f67bb3f637764ce2b117fc))
* **openclaw:** qualify private native backup recovery ([cee46b7](https://github.com/snfx-johaver/Athena/commit/cee46b7916438aa5e105197b27d3f1028c6818d9))
* **openclaw:** receive authoritative tool events and bind hashed audit IDs ([d5fdfce](https://github.com/snfx-johaver/Athena/commit/d5fdfce3f3dd2a4f5030fd8051ae6b01ab030d84))
* **openclaw:** recover reviewed unpublished native candidates ([0631062](https://github.com/snfx-johaver/Athena/commit/063106218b5303104326b819aa87b29b064ca821))
* **openclaw:** reject mismatched history run results ([cefb18a](https://github.com/snfx-johaver/Athena/commit/cefb18ae36299491f76e2492b6226cba123695f8))
* **openclaw:** reject terminal receipts bound to another run ([2ccf161](https://github.com/snfx-johaver/Athena/commit/2ccf161f5ad5aa998e99da280bbf942cce79473f))
* **openclaw:** remove persona-scoped Graph grant ([48ce857](https://github.com/snfx-johaver/Athena/commit/48ce8579bbb9213f1f351d0c3c09718009a29f69))
* **openclaw:** require exact GitHub CLI version ([8e91b8f](https://github.com/snfx-johaver/Athena/commit/8e91b8ffd4793657a8f1fd43a8670dd20201bc7b))
* **openclaw:** require source-backed Nexus board content ([50b594b](https://github.com/snfx-johaver/Athena/commit/50b594bb6de6b9c24271ab7e7c3a4895b07fc410))
* **openclaw:** reserve complete board result before request ([878e66d](https://github.com/snfx-johaver/Athena/commit/878e66d58e982e984dc4f0f3e9eb2772cbe35b3e))
* **openclaw:** restore native cross-agent delegation ([d173755](https://github.com/snfx-johaver/Athena/commit/d173755f27bdc68ccaf4ffdc285b564f0425578a))
* **openclaw:** use declared deferred publisher calls ([247b0d5](https://github.com/snfx-johaver/Athena/commit/247b0d5687e13a4183122a8d4e88d45076a61363))
* **openclaw:** verify canonical guidance projections and scoped shipping authority ([d2e96b8](https://github.com/snfx-johaver/Athena/commit/d2e96b818f0f0c1f89878af25bad2de1a629b3b2))
* **platform:** diagnose lifecycle stages and await registry ([6e402e8](https://github.com/snfx-johaver/Athena/commit/6e402e81eff1a33dac27c2db1c70dd8c239a7ba5))
* **platform:** replace managed database during full restore ([6787f1f](https://github.com/snfx-johaver/Athena/commit/6787f1f3efab10ddc6c75e2587c98a4fd750241d))
* **platform:** trace lifecycle driver substages safely ([ec5e999](https://github.com/snfx-johaver/Athena/commit/ec5e999547efa28499218d171a2c67a2197d43b4))
* **platform:** verify authoritative settings across lifecycle ([63228e3](https://github.com/snfx-johaver/Athena/commit/63228e3d0fe227ba803f61e2858810ef0381996b))
* **presentation:** restore Nature journey and steady avatar core ([91ed158](https://github.com/snfx-johaver/Athena/commit/91ed1588247c5f909565617aa1ce8f083af23d36))
* **presentation:** restore themed visuals and animated avatar fallback ([13e1099](https://github.com/snfx-johaver/Athena/commit/13e1099d8e0df9ef2384d8fc71d26ea2e10c3804))
* remove personal installation defaults and retired AI editors ([bbc6396](https://github.com/snfx-johaver/Athena/commit/bbc6396fb0b530c53aaa765541b91920c4cc1e3f))
* **route:** send route classifier tools by exact name only ([e2a8293](https://github.com/snfx-johaver/Athena/commit/e2a82939c93dcd3dc9add80e68de50af85f0198c))
* **search:** preserve native search through model policy migration ([eb9b426](https://github.com/snfx-johaver/Athena/commit/eb9b4267442ba54dd30003b9b273a7369df545de))
* stop inventing architecture migration endpoints ([c5eeb94](https://github.com/snfx-johaver/Athena/commit/c5eeb942802e5e8bdf4e3ed721fb6467f86ed421))
* **streaming:** exclude SSE responses from compression ([634793a](https://github.com/snfx-johaver/Athena/commit/634793ac84ce906dca0756dc06d45c3ace67d370))
* **theme:** replace supplied Nature tree model ([aa16e8b](https://github.com/snfx-johaver/Athena/commit/aa16e8bf74df1a7b800a0ea50169988e996f6c19))
* **themes:** synchronize palette with light and dark mode changes ([3583c0b](https://github.com/snfx-johaver/Athena/commit/3583c0bb8ea3c1bdb7e6b17cbffcbd7ed9cb9187))
* **ui:** make Code Rain readable and bound GPU work ([0205693](https://github.com/snfx-johaver/Athena/commit/02056937b41b90086854d94bd3eeb1a8372b33ed))
* **ui:** refresh integrated approval and conversation assets ([547e110](https://github.com/snfx-johaver/Athena/commit/547e110a12de5242f2bd889f67e3b194c07e71e6))
* **ui:** rename Kometa section to Media ([de78e1b](https://github.com/snfx-johaver/Athena/commit/de78e1b2f1b87f980af7f26b99bd72023ead5f24))
* **ui:** rename sections to Boards and Architecture ([bd5302e](https://github.com/snfx-johaver/Athena/commit/bd5302efda7c291dcd6d3d4e6c5652d8065c9da0))
* **unifi:** enforce GRID ownership for native reads ([450adb1](https://github.com/snfx-johaver/Athena/commit/450adb1db169b70217d36745c5dff80d4241349b))
* **unifi:** expose receipt framing diagnostic and pin receipt-missing causes ([ec73e2c](https://github.com/snfx-johaver/Athena/commit/ec73e2c347bd181c76add51d785214a37d1ad76d))
* **unifi:** normalize receipt line endings and require tool evidence guidance ([7db7b27](https://github.com/snfx-johaver/Athena/commit/7db7b27a762ff71b03198690d6d47d5aeddd6c6b))
* **unifi:** require reads in the current turn despite earlier results in history ([e04c072](https://github.com/snfx-johaver/Athena/commit/e04c0727365e77e15ce37ca569cbcb6d266ed983))
* **unifi:** state exact read-tool argument contract and show real stream failure reason ([5262c4a](https://github.com/snfx-johaver/Athena/commit/5262c4ac423c705d547a6562c74f9ce288b7827d))
* **updates:** authorize Microsoft admins and unblock subsequent releases ([32f8bd8](https://github.com/snfx-johaver/Athena/commit/32f8bd89e93c037d0ce971be4e10e1d721e976e7))
* **updates:** avoid anonymous administrator status polling ([f81bab0](https://github.com/snfx-johaver/Athena/commit/f81bab05ba7eb22cbf95bd618f94643d6547e410))
* **updates:** support reviewed private health bind address ([b3398af](https://github.com/snfx-johaver/Athena/commit/b3398af5748c7e5e5d41cc6d756ccb61140175f0))
* **voice:** accept barge-in during pending model runs ([26e0673](https://github.com/snfx-johaver/Athena/commit/26e0673a7f49d6a0e77bd23f6f09b42a839fb9fa))
* **voice:** clear barge monitor after recorder start failure ([2816c45](https://github.com/snfx-johaver/Athena/commit/2816c45d42a09180be4c34778c7c13978e7944aa))
* **voice:** correlate transcription attempts with backend VAD evidence ([9440808](https://github.com/snfx-johaver/Athena/commit/9440808b3b987b8fd3fb1954900e2aa262589de3))
* **voice:** detect conversation language without forcing English ([db9f141](https://github.com/snfx-johaver/Athena/commit/db9f141fd19b38289ecc6fe8af6460f87dbe58e4))
* **voice:** distinguish recorder setup failures from mic denial ([a12a899](https://github.com/snfx-johaver/Athena/commit/a12a899040a994cd4aaec279ee7174daadc6e104))
* **voice:** distinguish routing rejection from model failure ([53159e0](https://github.com/snfx-johaver/Athena/commit/53159e000430abd44ce94ff88c290fb2738d3c7e))
* **voice:** enable speech VAD for local batch transcription ([a40141d](https://github.com/snfx-johaver/Athena/commit/a40141d785b01378c1e41fd56b45c27f145e6412))
* **voice:** keep typed chat independent of microphone input ([3052b5b](https://github.com/snfx-johaver/Athena/commit/3052b5bb0b83740f91bc67e8ae6536b6bddad295))
* **voice:** make microphone mute authoritative for capture ([83b2f64](https://github.com/snfx-johaver/Athena/commit/83b2f6468a3fcf4808cfd42acf8cbc8f705f05eb))
* **voice:** preserve interruption audio and settle cancelled playback ([c1bb3a8](https://github.com/snfx-johaver/Athena/commit/c1bb3a852a4b14d90c639c5c134537f067269978))
* **voice:** refresh recorder and config module cache chain ([03e7fa0](https://github.com/snfx-johaver/Athena/commit/03e7fa0f8f892e6f0209bc2cc23fa5eb57865fe0))
* **voice:** reject measured room-floor clips before transcription ([a4af445](https://github.com/snfx-johaver/Athena/commit/a4af4456819f366c80379187f04ca98fcbf68f71))
* **voice:** retain delegated task abort ownership until settlement ([6064b63](https://github.com/snfx-johaver/Athena/commit/6064b6314b26340ac49c257f12116a570cb53820))
* **voice:** surface failed transcription HTTP responses ([f1ea084](https://github.com/snfx-johaver/Athena/commit/f1ea08433c3798bac401ea3edbdf209bc7f77798))
* **web:** bust cached app script after private-route repair ([bc7261c](https://github.com/snfx-johaver/Athena/commit/bc7261cbe159fa070ec1ef18b432e0d5ba64bb77))
* **whatsapp:** exclude updates from conversation read evidence ([4989203](https://github.com/snfx-johaver/Athena/commit/49892039ff65befdd4f31d0eb298d0900c2f2ea6))
* **widgets:** distinguish role guides from published reports ([ce5e7fd](https://github.com/snfx-johaver/Athena/commit/ce5e7fdbe924f8239d9fe4cfa6bd2d4f4680349d))
* **widgets:** keep negated aliases out of local commands ([57532d5](https://github.com/snfx-johaver/Athena/commit/57532d54a08119d9154fa44fe05793432145b61a))
* **widgets:** resolve standalone agent and Grid destinations ([922e887](https://github.com/snfx-johaver/Athena/commit/922e887a87cb5f829e66d5b587fa49243584e968))
* **widgets:** retain private context for Council card summaries ([b84f176](https://github.com/snfx-johaver/Athena/commit/b84f176a44e57bf49d8cd47e69986aa467708fd9))
* **widgets:** scroll to dynamically rendered agent destinations ([e31209f](https://github.com/snfx-johaver/Athena/commit/e31209f4834cacc3579cd393f677b6ff29de9630))


### Changed

* **ai:** retire separate Copilot chat adapter for native OpenClaw ([72bdc13](https://github.com/snfx-johaver/Athena/commit/72bdc131de4455b37307650fd90cafdc70ab3ec6))
* **openclaw:** externalize personal native deployment inputs ([7da0b14](https://github.com/snfx-johaver/Athena/commit/7da0b14c3cf823dbf4aa5742b7284e57d43c3e28))


### Documentation

* add friendly Athena introduction and installation guide ([0d23462](https://github.com/snfx-johaver/Athena/commit/0d23462504a776eba6278203cb226231e62aaf01))
* **agent:** clarify scoped settlement regression coverage ([9ddec61](https://github.com/snfx-johaver/Athena/commit/9ddec610c32753ed15d41eaee33bcd8ccc44694f))
* **agents:** reflect verified private ownership in mandates ([2a98db2](https://github.com/snfx-johaver/Athena/commit/2a98db29c1cb004e8f4dc800b36745a95ed90304))
* **athena:** distinguish platform from configured instances ([3033a28](https://github.com/snfx-johaver/Athena/commit/3033a28802fb37857e61d488dee12c2f5a1b07d9))
* **audit:** record separate live voice interruption acceptance ([a3aed7d](https://github.com/snfx-johaver/Athena/commit/a3aed7d5d2e076e2a773768770b55a0ba98b137d))
* document portable instance configuration modules ([19a9823](https://github.com/snfx-johaver/Athena/commit/19a982375c6eed2195ac529fda3854cd95090a46))
* **envoy:** correct isolated reasoning path and record native blocker ([6f601fd](https://github.com/snfx-johaver/Athena/commit/6f601fd976286237f5415307aaf057b14d00a6bc))
* **envoy:** record verified private preview cutover ([208e3cb](https://github.com/snfx-johaver/Athena/commit/208e3cb7d8e542014826a845002f7825cf2478cc))
* **envoy:** retire conflicting Scout LinkedIn installation guidance ([dccb974](https://github.com/snfx-johaver/Athena/commit/dccb974bbca835bba5b710c98c18c4b37ca8b85e))
* **fabric:** specify routing and remote stop evidence ([6d32906](https://github.com/snfx-johaver/Athena/commit/6d32906dc1453e21c68e4cc3b4a28e31378d6633))
* finish portable setup and integrated project reference ([965f46b](https://github.com/snfx-johaver/Athena/commit/965f46b6c9dc356335b54e53fee5ee81fad0621c))
* **frost:** clarify private memory tool discovery ([e461eaf](https://github.com/snfx-johaver/Athena/commit/e461eaf07a5a02bee526d3190a10ffed40ba52e9))
* **frost:** record canonical alignment and measured authority conflicts ([3a95c19](https://github.com/snfx-johaver/Athena/commit/3a95c190ca95ce67a5557c0c228981b1bb18d333))
* **frost:** record native continuation acceptance boundary ([c4fd4b6](https://github.com/snfx-johaver/Athena/commit/c4fd4b68aaab6ffd4f2f45d5c227e01594579166))
* **frost:** record partial dashboard writes and exact overflow ([ae8a978](https://github.com/snfx-johaver/Athena/commit/ae8a978295df341c07ad85925208614b4843d484))
* **frost:** record runtime rollout and qualified UniFi refresh ([80b104c](https://github.com/snfx-johaver/Athena/commit/80b104c67a97ef6ea34ef1071b6a7f00075db6f8))
* **frost:** record simplified native rollout and daily schedules ([fae9310](https://github.com/snfx-johaver/Athena/commit/fae93109fb91463300f955a2a3a72d10d7e2c6a0))
* **frost:** record staged production readiness ([4b4c447](https://github.com/snfx-johaver/Athena/commit/4b4c44754008c8115605f673953fa0eb0d224cba))
* **frost:** record verified native production cutover ([8e1ab22](https://github.com/snfx-johaver/Athena/commit/8e1ab223e0df54302fd38733dc50fb7c38ad1404))
* **frost:** record verified publisher endpoint correction ([fd586b4](https://github.com/snfx-johaver/Athena/commit/fd586b46b9daca16408e102229168d6002b4a464))
* **frost:** record verified widget rollout and remaining qualification ([50c7166](https://github.com/snfx-johaver/Athena/commit/50c716608f235b781e1c5d3d96ab268bf12d95b5))
* **frost:** verify shared database rollback coverage ([b100dcc](https://github.com/snfx-johaver/Athena/commit/b100dcc981b6cfc31fbce1667630802ac17a406b))
* **keeper:** align retrieval guidance with native architecture ([4b74aaf](https://github.com/snfx-johaver/Athena/commit/4b74aaf626f674b2e56308fffda75e9d7800cf48))
* **keeper:** distinguish missing NAS and document source contracts ([9a676c6](https://github.com/snfx-johaver/Athena/commit/9a676c63472e6e37b5d23dbecb62890200996d07))
* **keeper:** distinguish native read and isolated extension proof ([6b1e029](https://github.com/snfx-johaver/Athena/commit/6b1e029a4ac9bc54840b445051a06ab29a7298ed))
* **keeper:** record composed deployment-image acceptance ([fed66bf](https://github.com/snfx-johaver/Athena/commit/fed66bf01e9e28354d64149a15ff650412db58a8))
* **keeper:** verify current database candidate restore ([9d0ca7a](https://github.com/snfx-johaver/Athena/commit/9d0ca7ac4fc9d0df132c32650bbe797c3c501a2f))
* **openclaw:** list private native operator tooling ([8eb0092](https://github.com/snfx-johaver/Athena/commit/8eb0092d27cce51528c7ac238561a4e2b3db25c9))
* **openclaw:** record main-native OneDrive receipt and cron triggers meaning ([4acf0a7](https://github.com/snfx-johaver/Athena/commit/4acf0a79771ed57ee958fae21e9b1529970b0b16))
* **openclaw:** record sandbox-preserving browser qualification ([94d29ae](https://github.com/snfx-johaver/Athena/commit/94d29ae28c84a45277bcade3c2220ba69c101323))
* **security:** record repository sharing audit ([23bd0d6](https://github.com/snfx-johaver/Athena/commit/23bd0d611351084961662a7118021fe4dc22985e))
* **unifi:** record completed direct integration cutover ([00f753f](https://github.com/snfx-johaver/Athena/commit/00f753f214cc3825f204e8da7f9daf3a210ac8fa))


### Maintenance

* exclude local artifacts and accept build commits ([41aa94c](https://github.com/snfx-johaver/Athena/commit/41aa94c62c1372e44a56cb01d3e4ff0203c27f12))
* **git:** reconcile previously squash-merged branch history ([b237821](https://github.com/snfx-johaver/Athena/commit/b237821e3f6b95e7effdb238cd93e71d976f3574))
* keep private browser captures outside tracked source ([7618df0](https://github.com/snfx-johaver/Athena/commit/7618df0293d6bc0f4fd3d0edbfcb188cbbb4c479))
* **keeper:** add isolated AGE and pgvector qualification image ([9574c2b](https://github.com/snfx-johaver/Athena/commit/9574c2b2af5678ba87df927fa8c63e90ad5436a5))
* **release:** prepare digital tree 5.35.5 candidate ([ec3b3d2](https://github.com/snfx-johaver/Athena/commit/ec3b3d26e9943d6f85bf8dee0a53604e7792d508))
* **release:** prepare integrated 5.35.4 candidate ([d14c28d](https://github.com/snfx-johaver/Athena/commit/d14c28d33c60deb15ca1797de790e861630c9205))
* **repo:** update canonical repository references ([16037fc](https://github.com/snfx-johaver/Athena/commit/16037fcbc143619c48c1f2f30c31d26d076ba7ba))

## 5.35.7 (2026-10-25)

### Added

* **theme:** add selectable tree GLB and UV texture defaults for GAIA Nature while preserving saved model and texture overrides.

## 5.35.6 (2026-10-24)

### Added

* **models:** include the improved tree of life with embedded walnut bark, emerald foliage and warm emissive amber-root materials. Keep all earlier models available.
* **theme:** add None (use model materials) to disable image matcaps without losing the selected theme.

### Fixed

* **models:** keep the improved tree upright and avoid adding estimated facial eye glow to the supplied trees.

## 5.35.5 (2026-10-24)

### Added

* **models:** include the self-contained digital tree GLB in the application image for selection in Admin. No existing model preference is changed.
* **models:** include the supplied tree-of-life GLB with deep roots as another selectable model.
* **theme:** add persistent custom GLB and image texture uploads and an explicit per-theme option to hide the spine.

### Fixed

* **models:** display both supplied Z-up trees upright in the site and Admin preview without altering the original files or other model orientations.

### Deployment

* Prepared for the signed Admin updater after operator review and a fresh native idle gate. This entry is not evidence of deployment or feed publication.

## [5.35.2](https://github.com/snfx-johaver/snfx-online/compare/v5.35.1...v5.35.2) (2026-10-10)


### Fixed

* **chat:** keep OpenClaw turns alive through idle proxies ([#293](https://github.com/snfx-johaver/snfx-online/issues/293)) ([d6f14db](https://github.com/snfx-johaver/snfx-online/commit/d6f14db188799a2f0fce7995f6eb2ea6650b3d17))

## [5.35.1](https://github.com/snfx-johaver/snfx-online/compare/v5.35.0...v5.35.1) (2026-10-10)

## [5.35.0](https://github.com/snfx-johaver/snfx-online/compare/v5.34.2...v5.35.0) (2026-10-10)


### Added

* **hub:** show person KPI and training overview ([#292](https://github.com/snfx-johaver/snfx-online/issues/292)) ([7204837](https://github.com/snfx-johaver/snfx-online/commit/72048379f6f8c4a60d16a284ba430f57ce9bf7f9))

## [5.34.2](https://github.com/snfx-johaver/snfx-online/compare/v5.34.1...v5.34.2) (2026-10-10)


### Fixed

* **frost:** integrate remaining remediation streams and Scout readiness ([#291](https://github.com/snfx-johaver/snfx-online/issues/291)) ([ee0e160](https://github.com/snfx-johaver/snfx-online/commit/ee0e160221c7231207f941e129fc96a4dfbc1c2c))

## [5.34.1](https://github.com/snfx-johaver/snfx-online/compare/v5.34.0...v5.34.1) (2026-10-10)


### Fixed

* **agent:** preserve attributed terminal results ([#287](https://github.com/snfx-johaver/snfx-online/issues/287)) ([4000c06](https://github.com/snfx-johaver/snfx-online/commit/4000c06a7bfe5b22f093b54621c9ae8783ba475e))

## [5.34.0](https://github.com/snfx-johaver/snfx-online/compare/v5.33.9...v5.34.0) (2026-10-10)


### Added

* **agent:** return actionable approvals ([#286](https://github.com/snfx-johaver/snfx-online/issues/286)) ([01c147e](https://github.com/snfx-johaver/snfx-online/commit/01c147e0c2ed5781e7325587887657b205e738b6))

## [5.33.9](https://github.com/snfx-johaver/snfx-online/compare/v5.33.8...v5.33.9) (2026-10-10)


### Fixed

* **agent:** bound responsibility summaries ([80f3e9f](https://github.com/snfx-johaver/snfx-online/commit/80f3e9fbd718410820c49bd9caeb62f6d03b6db5))
* **agent:** deny raw responsibility details ([fd7249b](https://github.com/snfx-johaver/snfx-online/commit/fd7249b85d768ebc61443667de8c552cb0fe2ec3))

## [5.33.8](https://github.com/snfx-johaver/snfx-online/compare/v5.33.7...v5.33.8) (2026-10-10)


### Fixed

* **frost:** cover linkedin intent wrappers ([c4c7be7](https://github.com/snfx-johaver/snfx-online/commit/c4c7be78308e9fde3651551e435843ba8225399f))
* **frost:** distinguish linkedin action intent ([08946be](https://github.com/snfx-johaver/snfx-online/commit/08946be91075cf24102fb8b98ed6ef537e777167))
* **frost:** expose linkedin authority boundary ([606aa77](https://github.com/snfx-johaver/snfx-online/commit/606aa77f87ac5b40d7b8aee26f500e47cae71e31))
* **frost:** preserve linkedin boundary metadata ([d1846be](https://github.com/snfx-johaver/snfx-online/commit/d1846bebf0131aa8785cbe870dfbaaf1f654de0d))
* **frost:** preserve linkedin draft prohibitions ([65f7bb6](https://github.com/snfx-johaver/snfx-online/commit/65f7bb662375300e7c5cbd08656e3099df98d2d9))
* **frost:** require explicit linkedin draft intent ([4919189](https://github.com/snfx-johaver/snfx-online/commit/4919189ea4d7ec18950bce0276e794f1d7afd590))
* **frost:** route sentinel linkedin drafts ([854b248](https://github.com/snfx-johaver/snfx-online/commit/854b2483093287419afa933624ddb2c751155364))
* **frost:** tighten linkedin prompt routing ([803bea1](https://github.com/snfx-johaver/snfx-online/commit/803bea19d9bc34990fd969fe591dc65a4ce64b00))

## [5.33.7](https://github.com/snfx-johaver/snfx-online/compare/v5.33.6...v5.33.7) (2026-10-10)


### Fixed

* **frost:** block widget fallback while loading ([db9b9d4](https://github.com/snfx-johaver/snfx-online/commit/db9b9d43d590c7813c69a691097d1039d043b141))
* **frost:** handle explicit widget commands locally ([b3e9514](https://github.com/snfx-johaver/snfx-online/commit/b3e95146d8e93085dbbb92eee04b932546fe7e9f))
* **frost:** preserve non-widget voice routing ([fd3da6b](https://github.com/snfx-johaver/snfx-online/commit/fd3da6bda87f4852a632aa9e17a018ace6772b03))

## [5.33.6](https://github.com/snfx-johaver/snfx-online/compare/v5.33.5...v5.33.6) (2026-10-10)


### Fixed

* **ai:** bound HA classifier requests ([28c0b9b](https://github.com/snfx-johaver/snfx-online/commit/28c0b9bc2feb559972992b97496dc784e17833b7))

## [5.33.5](https://github.com/snfx-johaver/snfx-online/compare/v5.33.4...v5.33.5) (2026-10-10)


### Fixed

* **ai:** abort blocked stream writes ([2435dfb](https://github.com/snfx-johaver/snfx-online/commit/2435dfb493b6a863db2d66db3b77e83e7f33b7af))
* **ai:** abort stalled provider streams ([b5d0b1e](https://github.com/snfx-johaver/snfx-online/commit/b5d0b1ef8f6fec62de426c1133e59155486ee82a))
* **ai:** keep Hermes provider label bounded ([9eca003](https://github.com/snfx-johaver/snfx-online/commit/9eca003a392ab1955d3c44163e255d016f079da3))
* **ai:** preserve Hermes timeout semantics ([01496e0](https://github.com/snfx-johaver/snfx-online/commit/01496e0abbd4b26106080bf5cda7ea6d17aef78f))
* **ai:** preserve timeout error headroom ([33af292](https://github.com/snfx-johaver/snfx-online/commit/33af2925c4a096959014e6e4cec66e093cfe20d0))
* **ai:** queue timeout terminal frames ([84badb0](https://github.com/snfx-johaver/snfx-online/commit/84badb09b564034078ea37dec5646be0183f08f7))
* **ai:** reject incomplete provider streams ([63f9cef](https://github.com/snfx-johaver/snfx-online/commit/63f9cefaa05960842d14e8f1ecde681ed907e2c7))
* **ai:** reject malformed stream bytes ([f2f04b8](https://github.com/snfx-johaver/snfx-online/commit/f2f04b896fdafa99cc098f2f7021e38804ba75ad))
* **ai:** require proven stream completion ([1c362a9](https://github.com/snfx-johaver/snfx-online/commit/1c362a9f3d96f73eec67f71a20d8abeba9db33f5))
* **ai:** start direct chat deadline early ([d1636ca](https://github.com/snfx-johaver/snfx-online/commit/d1636ca771747ae5ef928338236999d2ae9a870f))

## [5.33.4](https://github.com/snfx-johaver/snfx-online/compare/v5.33.3...v5.33.4) (2026-10-10)


### Fixed

* **ai:** classify home assistant chat server-side ([9c55718](https://github.com/snfx-johaver/snfx-online/commit/9c557185f5d9322c81b7a8924fa4cddbb21a9064))
* **ai:** cover all home assistant classifier providers ([79b3916](https://github.com/snfx-johaver/snfx-online/commit/79b3916ac400eb5b58702b4986a121117efbb9be))
* **ai:** fail closed before home assistant fallback ([bc72dd4](https://github.com/snfx-johaver/snfx-online/commit/bc72dd4e2c44b01d92ecb8f27b064e76118df2e9))
* **ai:** fail closed on HA classifier errors ([e2c8790](https://github.com/snfx-johaver/snfx-online/commit/e2c87906d93d9cd0f9417317ec3e62e6deea1e7c))
* **ai:** harden authoritative home assistant dispatch ([af62995](https://github.com/snfx-johaver/snfx-online/commit/af62995626ae4a5b0ff1cc03b64527a372bec950))
* **ai:** harden HA classifier stream state ([b181f7b](https://github.com/snfx-johaver/snfx-online/commit/b181f7bc6767e889a10cb4134838193fa976d447))
* **ai:** preserve provider configuration statuses ([1e50f11](https://github.com/snfx-johaver/snfx-online/commit/1e50f1188af42295c9a4c7d54223fba53d046d64))
* **ai:** reject incomplete HA classifier streams ([7199213](https://github.com/snfx-johaver/snfx-online/commit/7199213f02fe4e1375ce2079478660a668165257))
* **ai:** require exact HA evidence ([1468190](https://github.com/snfx-johaver/snfx-online/commit/146819083e4d0ec2c6ad6fd8de5df023e0945ec9))
* **ai:** restore authoritative home assistant routing ([fc410a2](https://github.com/snfx-johaver/snfx-online/commit/fc410a2897a8d7e528a6ab095b0567cae445ae77))
* **ai:** track HA classifier completion ([e29988c](https://github.com/snfx-johaver/snfx-online/commit/e29988cb5fec46264940a9a0d3438a00cdaa427f))

## [5.33.3](https://github.com/snfx-johaver/snfx-online/compare/v5.33.2...v5.33.3) (2026-10-09)


### Fixed

* **ai:** make model admission deterministic ([ac3d1f7](https://github.com/snfx-johaver/snfx-online/commit/ac3d1f757145fb16604f1706d421bcf623ca5518))
* **ai:** normalize model catalogue shapes ([e81ae06](https://github.com/snfx-johaver/snfx-online/commit/e81ae0624905dc945a163e4be8f7d8afac3955ca))
* **ai:** preserve model admission atomicity ([a3ffdab](https://github.com/snfx-johaver/snfx-online/commit/a3ffdab87d212794ca4cb9f1e08b6c149d5da5da))
* **ai:** reconcile unavailable chat models ([b8fd099](https://github.com/snfx-johaver/snfx-online/commit/b8fd0993c1ec3c087d52a1b9a617eec6f7de307e))
* **ai:** reject malformed model entries ([37b8082](https://github.com/snfx-johaver/snfx-online/commit/37b8082fbd5d8752b7b99bf701633179712238f4))

## [5.33.2](https://github.com/snfx-johaver/snfx-online/compare/v5.33.1...v5.33.2) (2026-10-09)


### Fixed

* **grid:** ground network and protect operations ([abc5a5b](https://github.com/snfx-johaver/snfx-online/commit/abc5a5b147f15a69712f4eaad6372ef4c46db295))

## [5.33.1](https://github.com/snfx-johaver/snfx-online/compare/v5.33.0...v5.33.1) (2026-10-09)


### Fixed

* **openclaw:** sanitize MCP catalogue collection ([74fcda6](https://github.com/snfx-johaver/snfx-online/commit/74fcda61b1540f0e9dd750b48c4ee5b5cfbca051))

## [5.33.0](https://github.com/snfx-johaver/snfx-online/compare/v5.32.15...v5.33.0) (2026-10-09)


### Added

* **frost:** redesign boards as executive action surfaces ([8a26d60](https://github.com/snfx-johaver/snfx-online/commit/8a26d60b14a0708ad7353174721b65757e17c515))


### Fixed

* **frost:** preserve board views and action state ([0688c07](https://github.com/snfx-johaver/snfx-online/commit/0688c07e9f110394f76686d86dd50107fe52cd5e))

## [5.32.15](https://github.com/snfx-johaver/snfx-online/compare/v5.32.14...v5.32.15) (2026-10-09)


### Fixed

* **voice:** tune OpenClaw Talk responses ([041aa21](https://github.com/snfx-johaver/snfx-online/commit/041aa21fe55083898f6fbcf23e0c8a355e17acbb))

## [5.32.14](https://github.com/snfx-johaver/snfx-online/compare/v5.32.13...v5.32.14) (2026-10-09)


### Fixed

* **kometa:** fail runner jobs on authoritative log errors ([#261](https://github.com/snfx-johaver/snfx-online/issues/261)) ([55b2ab2](https://github.com/snfx-johaver/snfx-online/commit/55b2ab2d3a2499ab5a49afd89f38584080080d2d))

## [5.32.13](https://github.com/snfx-johaver/snfx-online/compare/v5.32.12...v5.32.13) (2026-10-09)

## [5.32.12](https://github.com/snfx-johaver/snfx-online/compare/v5.32.11...v5.32.12) (2026-10-09)


### Fixed

* **widgets:** minimize disconnected entries ([#273](https://github.com/snfx-johaver/snfx-online/issues/273)) ([584ce49](https://github.com/snfx-johaver/snfx-online/commit/584ce493f92ceaa9034642f93f0dc62656f3c4bd))

## [5.32.11](https://github.com/snfx-johaver/snfx-online/compare/v5.32.10...v5.32.11) (2026-10-09)


### Fixed

* **frost:** restore browser task launches ([#269](https://github.com/snfx-johaver/snfx-online/issues/269)) ([3c06717](https://github.com/snfx-johaver/snfx-online/commit/3c0671737bdab91a1f27069b4a9c81ac44d9688d))

## [5.32.10](https://github.com/snfx-johaver/snfx-online/compare/v5.32.9...v5.32.10) (2026-10-09)


### Fixed

* **chat:** settle reopened history at bottom ([#270](https://github.com/snfx-johaver/snfx-online/issues/270)) ([e208a31](https://github.com/snfx-johaver/snfx-online/commit/e208a3172ad4cda57ca76d07f6ed87e20f16a9f4))

## [5.32.9](https://github.com/snfx-johaver/snfx-online/compare/v5.32.8...v5.32.9) (2026-10-09)


### Fixed

* **widgets:** restore live Synology telemetry ([#271](https://github.com/snfx-johaver/snfx-online/issues/271)) ([0687d20](https://github.com/snfx-johaver/snfx-online/commit/0687d20f7f4b571d7cabd560a3cbc7a0a0950b0b))

## [5.32.8](https://github.com/snfx-johaver/snfx-online/compare/v5.32.7...v5.32.8) (2026-10-09)


### Fixed

* **widgets:** persist command presentations ([#268](https://github.com/snfx-johaver/snfx-online/issues/268)) ([a94b9f4](https://github.com/snfx-johaver/snfx-online/commit/a94b9f408d63c4b10a558bd8741f9c70b92544eb))

## [5.32.7](https://github.com/snfx-johaver/snfx-online/compare/v5.32.6...v5.32.7) (2026-10-09)


### Fixed

* **chat:** recover archived gateway sessions ([#266](https://github.com/snfx-johaver/snfx-online/issues/266)) ([35b3ef8](https://github.com/snfx-johaver/snfx-online/commit/35b3ef861da176f6dd424cdbd6278bf290f85967))
* **widgets:** restore direct Synology metrics ([#267](https://github.com/snfx-johaver/snfx-online/issues/267)) ([d3d0d72](https://github.com/snfx-johaver/snfx-online/commit/d3d0d72ca842094d6d5aad012a564f5239a9f769))

## [5.32.6](https://github.com/snfx-johaver/snfx-online/compare/v5.32.5...v5.32.6) (2026-10-09)


### Fixed

* **deploy:** resolve sidecars by compose service ([#265](https://github.com/snfx-johaver/snfx-online/issues/265)) ([8ee79f0](https://github.com/snfx-johaver/snfx-online/commit/8ee79f09cf47e26b32cd6d889b4b46ba2eca2d93))

## [5.32.5](https://github.com/snfx-johaver/snfx-online/compare/v5.32.4...v5.32.5) (2026-10-09)


### Fixed

* **security:** isolate web-grounded MCP turns ([#264](https://github.com/snfx-johaver/snfx-online/issues/264)) ([9b4df95](https://github.com/snfx-johaver/snfx-online/commit/9b4df9595d7e472a2089428c89f12bb9cbf80c8d))

## [5.32.4](https://github.com/snfx-johaver/snfx-online/compare/v5.32.3...v5.32.4) (2026-10-09)


### Fixed

* **openclaw:** grant hearth mail tools ([#263](https://github.com/snfx-johaver/snfx-online/issues/263)) ([ed8ab3e](https://github.com/snfx-johaver/snfx-online/commit/ed8ab3eeb2d2612ab65b94f99708c8946809d4c1))

## [5.32.3](https://github.com/snfx-johaver/snfx-online/compare/v5.32.2...v5.32.3) (2026-10-09)


### Performance

* **browser:** reduce hidden task polling ([#262](https://github.com/snfx-johaver/snfx-online/issues/262)) ([624104c](https://github.com/snfx-johaver/snfx-online/commit/624104ca76cbed7d31a805708130b16a8d60625a))

## [5.32.2](https://github.com/snfx-johaver/snfx-online/compare/v5.32.1...v5.32.2) (2026-10-09)


### Fixed

* **home:** restore overwritten homepage safeguards ([#259](https://github.com/snfx-johaver/snfx-online/issues/259)) ([938c983](https://github.com/snfx-johaver/snfx-online/commit/938c983d34165ce6f10e164bd85767fba956f21c))

## [5.32.1](https://github.com/snfx-johaver/snfx-online/compare/v5.32.0...v5.32.1) (2026-10-09)


### Fixed

* **architecture:** retire Open WebUI and MCPO from current maps ([#260](https://github.com/snfx-johaver/snfx-online/issues/260)) ([2382b5e](https://github.com/snfx-johaver/snfx-online/commit/2382b5ee0da05dcb395bb902d6adad89df697478))

## [5.32.0](https://github.com/snfx-johaver/snfx-online/compare/v5.31.0...v5.32.0) (2026-10-08)


### Added

* add permission-aware shared agent knowledge ([71fae85](https://github.com/snfx-johaver/snfx-online/commit/71fae857ccc53520b369f0c66d2fc3919b352b91))
* **admin:** group navigation and integrations ([9e657ee](https://github.com/snfx-johaver/snfx-online/commit/9e657eece29763c60d341aace956bc8470943efb))
* **agent:** add durable runtime fabric ([98b5134](https://github.com/snfx-johaver/snfx-online/commit/98b513428b6357490a7117ef7fb061ad9ed52028))
* **ai:** add permission-aware site rag ([dd97d29](https://github.com/snfx-johaver/snfx-online/commit/dd97d299c95bf4a2cf0a0a549ba978d8e84e372b))
* **architecture:** add animated routing views ([672e53f](https://github.com/snfx-johaver/snfx-online/commit/672e53fef5aaa0c3471b3716f60eed6b7198044b))
* **architecture:** add operational whole-system blueprint ([4b97506](https://github.com/snfx-johaver/snfx-online/commit/4b97506f964f800477c0380381243020364c9f70))
* **architecture:** navigate system constellations and layer hierarchy ([73727fa](https://github.com/snfx-johaver/snfx-online/commit/73727fa2d125e06ba0cf0b63f0a617bb60b166be))
* **command:** unify navigation and infrastructure metrics ([5a33039](https://github.com/snfx-johaver/snfx-online/commit/5a330390458f5e19b41aa742161fdd7c85c64aef))
* **content:** add local AI writing assistant ([b5321bb](https://github.com/snfx-johaver/snfx-online/commit/b5321bbc1ef5bdad89c3abe919e89e5a51ce37fc))
* **curator:** add comprehensive manager parity ([31b2247](https://github.com/snfx-johaver/snfx-online/commit/31b22470ca868be66d97efaa92510450317ae029))
* **curator:** add home media operations ([a96d52d](https://github.com/snfx-johaver/snfx-online/commit/a96d52d9da6680ae66154fc0d055ca09f1d28b48))
* **curator:** add Plex curation insights ([625840e](https://github.com/snfx-johaver/snfx-online/commit/625840e20306b695ddd2f092150377bbcd5864de))
* **curator:** manage separator posters ([328e97a](https://github.com/snfx-johaver/snfx-online/commit/328e97a7adc8f2245550677f78d62f2899107999))
* **curator:** rename Kometa section surfaces ([681cd2a](https://github.com/snfx-johaver/snfx-online/commit/681cd2aff56698179612a166703d04db511895cf))
* **frost:** add actionable board feedback queue ([5468757](https://github.com/snfx-johaver/snfx-online/commit/5468757b2f89da071ca0f4daebedf19e8dc63c06))
* **frost:** add agent widgets and board shortcuts ([ecb0e3c](https://github.com/snfx-johaver/snfx-online/commit/ecb0e3cdcb8c817c26af3e12f40828a14b0cd58e))
* **frost:** add analogue command clock ([17ff4c0](https://github.com/snfx-johaver/snfx-online/commit/17ff4c09e6264f84c243edcc20d779f28b9384b1))
* **frost:** add animated chat and agent mode bar ([f9edc85](https://github.com/snfx-johaver/snfx-online/commit/f9edc85b28418f34725cc2b9a45eddf615ddbc06))
* **frost:** add browser agent and widget platform ([72b69a7](https://github.com/snfx-johaver/snfx-online/commit/72b69a71ba4f229715f5aa4a07cac333d98b16c1))
* **frost:** add default microphone setting ([e84600f](https://github.com/snfx-johaver/snfx-online/commit/e84600fa631509d4949df833742afa5fe42d630d))
* **frost:** add draggable responsive widgets ([78b2d36](https://github.com/snfx-johaver/snfx-online/commit/78b2d369fdb9a51837d5740c6782cf778a7a40e9))
* **frost:** add execution-capable agent contracts ([d2b2cce](https://github.com/snfx-johaver/snfx-online/commit/d2b2ccee1f025dec7d3e16bead6c85a6f256910b))
* **frost:** add responsive widget rail columns ([33b2f08](https://github.com/snfx-johaver/snfx-online/commit/33b2f08a78ba9a26cbd5b2dc9d29487f4bc96df9))
* **frost:** add weather command widget ([b7f8c7b](https://github.com/snfx-johaver/snfx-online/commit/b7f8c7b6d78641fceeca58f41a23d62f564ddd58))
* **frost:** add widget presentation shadow contract ([99b30ae](https://github.com/snfx-johaver/snfx-online/commit/99b30ae9e92b5784918ae755b5535e9ffca3ccf6))
* **frost:** allow six widget columns per side ([eb55deb](https://github.com/snfx-johaver/snfx-online/commit/eb55debd345a7f14820778224bef1f2d5a53e0df))
* **frost:** configure widgets in their admin cards ([ec193b5](https://github.com/snfx-johaver/snfx-online/commit/ec193b5b013c43c0c1cfa8a96ae2d80873072802))
* **frost:** connect actionable board runtimes ([66e10c5](https://github.com/snfx-johaver/snfx-online/commit/66e10c54541368734accba02edbfce9835a4d9c0))
* **frost:** coordinate Agent Services presentation ([e2f92b5](https://github.com/snfx-johaver/snfx-online/commit/e2f92b51054fffc3d155109741c6925837292a65))
* **frost:** coordinate Agent Tasks presentation ([a83fa79](https://github.com/snfx-johaver/snfx-online/commit/a83fa79161870789c4e176771fe9a186abe30688))
* **frost:** coordinate AI Request Flow presentation ([18d3206](https://github.com/snfx-johaver/snfx-online/commit/18d3206059032d94acba9a53daf39d9291f423e8))
* **frost:** coordinate Atlas Agent presentation ([23f994c](https://github.com/snfx-johaver/snfx-online/commit/23f994cf4a892be411e604f457525ab1ad9691fe))
* **frost:** coordinate Aureus Agent presentation ([1d1df2f](https://github.com/snfx-johaver/snfx-online/commit/1d1df2f5c1ea496955696efab401cc135c853163))
* **frost:** coordinate Browser Tasks presentation ([c0d5a39](https://github.com/snfx-johaver/snfx-online/commit/c0d5a39403ed8d5cc1ee7b1a0c5a651622ace2f4))
* **frost:** coordinate contextual Clock presentation ([ede45fd](https://github.com/snfx-johaver/snfx-online/commit/ede45fdb8ba95654e4f227136b44cf8d4695e529))
* **frost:** coordinate contextual Weather presentation ([399c631](https://github.com/snfx-johaver/snfx-online/commit/399c6317d941f7cb444a9823012f19639bb81b65))
* **frost:** coordinate Curator Agent presentation ([44ce165](https://github.com/snfx-johaver/snfx-online/commit/44ce1650f264187a07d070d88274c1a1bb4c1ee6))
* **frost:** coordinate Curator Galaxy presentation ([8b5c628](https://github.com/snfx-johaver/snfx-online/commit/8b5c6285a20b7caa5a044a7e1359fb178838f125))
* **frost:** coordinate Envoy Agent presentation ([c6db643](https://github.com/snfx-johaver/snfx-online/commit/c6db643c63d4ad89248cfa47bcc5875706b68134))
* **frost:** coordinate Forge Agent presentation ([42e5ff1](https://github.com/snfx-johaver/snfx-online/commit/42e5ff1310f77b194b5b320e686896012f360cf0))
* **frost:** coordinate Frost Activity presentation ([cf11e3b](https://github.com/snfx-johaver/snfx-online/commit/cf11e3b3a4ba0307d6f4a136aaa463e75fddecf4))
* **frost:** coordinate GitHub presentation ([f64edab](https://github.com/snfx-johaver/snfx-online/commit/f64edab88e1cc57617666df5fac65f528d9d5f09))
* **frost:** coordinate Grid Agent presentation ([1b2c99f](https://github.com/snfx-johaver/snfx-online/commit/1b2c99f8667ad27fd3e89ef6904ea297e162553f))
* **frost:** coordinate Hearth Agent presentation ([ead454a](https://github.com/snfx-johaver/snfx-online/commit/ead454a93855b6d3528cc4eb3e415d68fe46be21))
* **frost:** coordinate Home Assistant presentation ([2bfa91c](https://github.com/snfx-johaver/snfx-online/commit/2bfa91ca634d260dde47b7023958817b6d4b4369))
* **frost:** coordinate Hub Agent presentation ([0f9793a](https://github.com/snfx-johaver/snfx-online/commit/0f9793a6d61753cf566ea982dc8be682f1b227eb))
* **frost:** coordinate Infrastructure presentation ([4f09ae7](https://github.com/snfx-johaver/snfx-online/commit/4f09ae730cc5fb6dc6febebdea4b9aa61aa1d3c2))
* **frost:** coordinate Keeper Agent presentation ([4716bd6](https://github.com/snfx-johaver/snfx-online/commit/4716bd65fb4e52f5cef1f5172f049441c9992361))
* **frost:** coordinate Nexus Agent presentation ([a5f25d9](https://github.com/snfx-johaver/snfx-online/commit/a5f25d92039c014b55a23f65d8e398baf577208a))
* **frost:** coordinate Pulse Agent presentation ([eaa1cd3](https://github.com/snfx-johaver/snfx-online/commit/eaa1cd3752b1f40bfb456f3b977dcba696275e86))
* **frost:** coordinate Sentinel Agent presentation ([3c45635](https://github.com/snfx-johaver/snfx-online/commit/3c45635402adbb6ee7c3796b2126286eba39feb6))
* **frost:** coordinate Site Status presentation ([768ce83](https://github.com/snfx-johaver/snfx-online/commit/768ce83e01bf0ee025c9f1ace663fd93b2967cd8))
* **frost:** coordinate Stack Pulse presentation ([7eb494b](https://github.com/snfx-johaver/snfx-online/commit/7eb494b5b9e63c4188d5bb1f08c63ad75cc4b1fa))
* **frost:** coordinate System Routing presentation ([4361507](https://github.com/snfx-johaver/snfx-online/commit/43615074437dcfebc6c3bdc7ee8ac8c575eecce3))
* **frost:** coordinate System Security presentation ([7a5c22d](https://github.com/snfx-johaver/snfx-online/commit/7a5c22dffbff038d160f2b1ebb8d1871dc07cead))
* **frost:** coordinate Website Sections presentation ([cf0cfc0](https://github.com/snfx-johaver/snfx-online/commit/cf0cfc0caacc3b0fab8e756cb6da95f81722663e))
* **frost:** enable guarded home controls ([9202dde](https://github.com/snfx-johaver/snfx-online/commit/9202ddee35eb681f488ef6ee567aa2448f836ba8))
* **frost:** gate HA and browser cutovers ([520a9a9](https://github.com/snfx-johaver/snfx-online/commit/520a9a918c3dcbcfdbd6c9b2d1ddce9b958f372e))
* **frost:** hand off contextual visual widgets ([951289e](https://github.com/snfx-johaver/snfx-online/commit/951289ef949cb236886fddeecb20183dd1135420))
* **frost:** mirror Home Assistant badges through MCP ([7ba0ac4](https://github.com/snfx-johaver/snfx-online/commit/7ba0ac4db3a930fae3a58482179125ab82bf5410))
* **frost:** mount chat agent mode bar ([58a03d7](https://github.com/snfx-johaver/snfx-online/commit/58a03d749aa04bcce1a80ef940d8d4d3fb1986e6))
* **frost:** personalize tools and widgets ([bc1b6c3](https://github.com/snfx-johaver/snfx-online/commit/bc1b6c30f6c870d8459b10bea8aadab07e3ca62f))
* **frost:** place work and private boards side by side ([9aec69d](https://github.com/snfx-johaver/snfx-online/commit/9aec69d27e19281efbd4e991b76730473d064624))
* **frost:** project lifecycle events ([5b747c3](https://github.com/snfx-johaver/snfx-online/commit/5b747c33cee22f8d554c0c468d3684bf4bc55982))
* **frost:** refine agent widgets with portraits and live metrics ([5d53566](https://github.com/snfx-johaver/snfx-online/commit/5d5356662416d8940037a28fa06e5b51c31fa7bf))
* **frost:** refine widget catalogue and shared views ([803a97f](https://github.com/snfx-johaver/snfx-online/commit/803a97f1599ffe618e30d989e7699b4fea6fae93))
* **frost:** streamline executive agent boards ([b14cc17](https://github.com/snfx-johaver/snfx-online/commit/b14cc17bfd67395fb27d025888b5c0d6614f8fea))
* **frost:** toggle daily and hourly weather forecasts ([17c54a9](https://github.com/snfx-johaver/snfx-online/commit/17c54a959ab5c30a223c58ee1ad6097e8d04bd3b))
* **frost:** unify observable agent routing ([704cfd0](https://github.com/snfx-johaver/snfx-online/commit/704cfd0b61ee32b5ef20c8af51521982c76d9ae6))
* **frost:** unify persona and live context ([642a264](https://github.com/snfx-johaver/snfx-online/commit/642a2646f3b567af69b77765eaae06d52d13877d))
* **governance:** add skills provenance workflow ([3e90c7f](https://github.com/snfx-johaver/snfx-online/commit/3e90c7f06d332f42d396dd9856675c9fb6f14f27))
* **kometa:** add collection focus and movie details ([97bce44](https://github.com/snfx-johaver/snfx-online/commit/97bce44d9b8a441a45b1b7669521077db3fa4f82))
* make Home Assistant routing authoritative ([a665a54](https://github.com/snfx-johaver/snfx-online/commit/a665a541265b76f61f9802119248932448b7d39e))
* **openclaw:** add Copilot agent runtime integration ([8720165](https://github.com/snfx-johaver/snfx-online/commit/87201652152333afe68244e0a0e1bf39284a293e))
* **openclaw:** add ENVOY LinkedIn enrichment ([9bcf505](https://github.com/snfx-johaver/snfx-online/commit/9bcf505fa5484164f21b0b51fb279228622a5716))
* **openclaw:** add safe Signal coexistence ([eb0cda0](https://github.com/snfx-johaver/snfx-online/commit/eb0cda0ebe980294c89f7ed8d5a4e606f8fe42f6))
* **openclaw:** configure official SearXNG plugin ([cdd4209](https://github.com/snfx-johaver/snfx-online/commit/cdd4209d47c79cfbfb54418494aa5bbc97fa73d5))
* **openclaw:** connect boards voice and lifecycle ([ce54ed3](https://github.com/snfx-johaver/snfx-online/commit/ce54ed37ee52357124a3c15e0c2ecc0ae2079809))
* **openclaw:** expand ENVOY agntdata research ([3348591](https://github.com/snfx-johaver/snfx-online/commit/3348591f36c4825c4f365b6c4983dbbfa0396ad9))
* **rag:** index permission-aware site knowledge ([fae64e3](https://github.com/snfx-johaver/snfx-online/commit/fae64e38b0c54c05e692efc6f7c7f4e21d138e7a))
* **ui:** overhaul light mode and responsive layouts ([2933cfd](https://github.com/snfx-johaver/snfx-online/commit/2933cfd8db6c129cd7ca93a1e494b4707d0dc5e8))
* **ui:** unify metric visual motion ([c191481](https://github.com/snfx-johaver/snfx-online/commit/c19148162c1950ff50cb07491b810cd0799e6771))


### Fixed

* **a11y:** label template picker controls ([694d650](https://github.com/snfx-johaver/snfx-online/commit/694d65089d35fdb817b593649352d37010acd4b7))
* address actionable audit findings ([914c9b1](https://github.com/snfx-johaver/snfx-online/commit/914c9b10210a2e58ee408a050126d5abf9eeb7e5))
* **admin:** align configuration and status evidence ([e4e5f5d](https://github.com/snfx-johaver/snfx-online/commit/e4e5f5d8499cd49a1951e28212f63140c17df9c4))
* **admin:** align navigation with main site ([af4af2d](https://github.com/snfx-johaver/snfx-online/commit/af4af2d697e548e20a90daf9a03bf2ee6757a256))
* **admin:** match site header and restore blue fox branding ([8633f01](https://github.com/snfx-johaver/snfx-online/commit/8633f01347bd812c647eae06757de7a5b903279b))
* **admin:** remove dark chart outlines ([abc999b](https://github.com/snfx-johaver/snfx-online/commit/abc999bcfffc504b2af754160678f3951aee7b6c))
* **agent:** close verified runtime limitations ([6a8a920](https://github.com/snfx-johaver/snfx-online/commit/6a8a9206a529750e5b78f899184ac08cf970dd90))
* **agent:** harden task event reporting ([22954fd](https://github.com/snfx-johaver/snfx-online/commit/22954fd79dfeea8625ab503edd8dca85461d38a7))
* **ai:** flush streaming headers before first token ([9a83c43](https://github.com/snfx-johaver/snfx-online/commit/9a83c43bd8bacc1115a688cf8fe43346f62ef3aa))
* **ai:** keep agent context headers proxy-safe ([9622ae2](https://github.com/snfx-johaver/snfx-online/commit/9622ae26b78c6f7d3cdd5ca4dacaa0580aede7cf))
* apply chat route to spoken turns ([6e7c1ba](https://github.com/snfx-johaver/snfx-online/commit/6e7c1ba0b2e734dcfb4e2a1ccd2b59f10077a5f9))
* **architecture:** prioritize view navigation ([0e76c5b](https://github.com/snfx-johaver/snfx-online/commit/0e76c5b4bd29dc6f1dd758dafc837e8081e33ff7))
* **architecture:** prioritize viewers and compact in-view controls ([c071678](https://github.com/snfx-johaver/snfx-online/commit/c071678f1aacd2b2215ce770cfc413f16d36963f))
* **architecture:** simplify system views ([cb8df28](https://github.com/snfx-johaver/snfx-online/commit/cb8df28dde46fba0c81754986f7f539b23f6a0ec))
* **audio:** remove ambient wind loop ([d44e1d0](https://github.com/snfx-johaver/snfx-online/commit/d44e1d0c2f000b5e55869a142970f389108ba539))
* **audio:** require explicit music playback ([7654ca6](https://github.com/snfx-johaver/snfx-online/commit/7654ca6a98a2653d927babcd206475fb76f54aaa))
* **browser:** enforce private network egress ([a6c2aab](https://github.com/snfx-johaver/snfx-online/commit/a6c2aaba72c683def5440acd5552488b14ea5a38))
* **browser:** permit final capability drop ([278bc34](https://github.com/snfx-johaver/snfx-online/commit/278bc3455f36767d6f0225a734b023f54133589a))
* **curator:** compact galaxy status toolbar ([77c4f2f](https://github.com/snfx-johaver/snfx-online/commit/77c4f2f99578d51f10bfe42246f78453f907c669))
* **curator:** declare image processing dependency ([37a6d8b](https://github.com/snfx-johaver/snfx-online/commit/37a6d8b8e1a217125413018868f2ae35064b63cc))
* **curator:** include yaml runtime dependency ([8853eb3](https://github.com/snfx-johaver/snfx-online/commit/8853eb36c542d4336da9a3efc293919aadbae76e))
* **curator:** load Plex people counts ([a650ed0](https://github.com/snfx-johaver/snfx-online/commit/a650ed0c1de4141301eb3bbf2857a257eb46fc8f))
* **curator:** package manager manifest ([9bdc36c](https://github.com/snfx-johaver/snfx-online/commit/9bdc36c34182df6be39c606a1f8fae4f4870ae81))
* **curator:** restore submenu rendering ([01f6448](https://github.com/snfx-johaver/snfx-online/commit/01f64489b4e4fc83add4231651a5e53e00e32433))
* **curator:** restore tab loader scope ([52a363d](https://github.com/snfx-johaver/snfx-online/commit/52a363df5faeb2aeceafb737d794b0b4ea218e5a))
* **curator:** sanitize config references ([2aa22de](https://github.com/snfx-johaver/snfx-online/commit/2aa22deaa6002053669a046fca558318f01c78ef))
* declare OpenClaw knowledge tools ([ef85050](https://github.com/snfx-johaver/snfx-online/commit/ef8505085ed9276e37abdc27829b45d68cf98ee5))
* **deploy:** define guards before validation ([8f0a300](https://github.com/snfx-johaver/snfx-online/commit/8f0a30078c63f7b5d161ccb00dd2e73b117934c7))
* **deploy:** include Curator runner ([40de014](https://github.com/snfx-johaver/snfx-online/commit/40de01437d098166a6a6c3aee43a83d612f9a823))
* **deploy:** retain backup families independently ([7b9b0ac](https://github.com/snfx-johaver/snfx-online/commit/7b9b0ace64caeb965d0d502e8e7c368c827388cf))
* **frost:** align section headings and published metric order ([c5ca3df](https://github.com/snfx-johaver/snfx-online/commit/c5ca3dfa0a6f6c9a409f4fd833ba4a1ff72a0290))
* **frost:** batch and verify room light controls ([89aaf6f](https://github.com/snfx-johaver/snfx-online/commit/89aaf6f9493254d45dda81735e80edb82a8236e8))
* **frost:** clarify agent reports and restore curator visibility ([64083cd](https://github.com/snfx-johaver/snfx-online/commit/64083cd196325e80c39cfdde4a697baa6f5d8fd8))
* **frost:** compact agent card headers and actions ([6e20476](https://github.com/snfx-johaver/snfx-online/commit/6e20476588afdddf266c9a7f977785c531956c36))
* **frost:** compact widget cards and unify accessible statuses ([a39ca35](https://github.com/snfx-johaver/snfx-online/commit/a39ca35af9e44074f18967580cb5f6da2d59423e))
* **frost:** connect HA widget directly to MCP ([a74d4f1](https://github.com/snfx-johaver/snfx-online/commit/a74d4f1f09c1b86d8af728e4bad0f30f9b8dd393))
* **frost:** constrain MCP route classification ([bddc3e7](https://github.com/snfx-johaver/snfx-online/commit/bddc3e7361688a8e148c168efde8493a2b306089))
* **frost:** consume widget commands through event fallback ([fa4e9db](https://github.com/snfx-johaver/snfx-online/commit/fa4e9db8c60f3358fa0c1d6c9d2844d40f7d9f74))
* **frost:** display actual Home Assistant light state ([f2e39e4](https://github.com/snfx-johaver/snfx-online/commit/f2e39e4f6b88c1ed807af2e5ec95051c174fcd4e))
* **frost:** fill mobile viewport safely ([adb822f](https://github.com/snfx-johaver/snfx-online/commit/adb822f62b488aa3515a2b589db9d8c25fea4410))
* **frost:** finish visible section rename ([f79690f](https://github.com/snfx-johaver/snfx-online/commit/f79690fab338a77d4beebb0360a13d914df74d59))
* **frost:** ground agent chat and browser tasks ([0f71175](https://github.com/snfx-johaver/snfx-online/commit/0f71175ae9893a5a518b5487f5a347e8b7986e9d))
* **frost:** initialize browser limiter before routes ([62a6663](https://github.com/snfx-johaver/snfx-online/commit/62a6663e4f0303d613179219692bc4b614c39d47))
* **frost:** invalidate stale command centre cache ([f0473cd](https://github.com/snfx-johaver/snfx-online/commit/f0473cd3bccaa491b48524635643e8a4c127231c))
* **frost:** keep agent status on authoritative context ([c602f31](https://github.com/snfx-johaver/snfx-online/commit/c602f31f2b748abd03c7c89c1a95192058edcd26))
* **frost:** keep contextual reveal optional ([87813f9](https://github.com/snfx-johaver/snfx-online/commit/87813f93fa3b1e7d5d190517b08bd97fc67affe2))
* **frost:** keep explicit web search out of browser followups ([7d83e20](https://github.com/snfx-johaver/snfx-online/commit/7d83e200c2dfa4381c4c70b2d2a66328e0afbb67))
* **frost:** keep mobile composer reachable ([6790090](https://github.com/snfx-johaver/snfx-online/commit/6790090707666d1b32593f0412bdcb8d724fd7ef))
* **frost:** keep mobile widgets below chat ([21fc84a](https://github.com/snfx-johaver/snfx-online/commit/21fc84a05b298b9833e7643b514ac45a5b1af615))
* **frost:** keep the full team visible across reports ([c4729d3](https://github.com/snfx-johaver/snfx-online/commit/c4729d3ceaf1eadefd6812626d57baefeafa527b))
* **frost:** keep weather media rules scoped ([77d8989](https://github.com/snfx-johaver/snfx-online/commit/77d898905b9fa56237b5a4a95711eda0efa9f102))
* **frost:** keep widget columns independently arranged ([82ae64c](https://github.com/snfx-johaver/snfx-online/commit/82ae64c0bd831d2abca5a4060f73fc8f2b83b321))
* **frost:** keep widget commands truthful ([b78ba5b](https://github.com/snfx-johaver/snfx-online/commit/b78ba5bd7cbba468f985dd7b8252247711ab9597))
* **frost:** make chat routing failures honest ([057c5a3](https://github.com/snfx-johaver/snfx-online/commit/057c5a3a8f0d4143c297edd3e1e1fb155f208d34))
* **frost:** migrate legacy Command labels ([f6d2977](https://github.com/snfx-johaver/snfx-online/commit/f6d2977e6ed9d14cd670c0ecd215fc4786d58117))
* **frost:** move command centre to standalone page ([004279e](https://github.com/snfx-johaver/snfx-online/commit/004279e8f65cc253034caa63f0f18cf70d1a15dc))
* **frost:** persist execution actions in production ([73c0fb7](https://github.com/snfx-johaver/snfx-online/commit/73c0fb7961d1c2a166b124cb2b38613a743b05bd))
* **frost:** persist MCP provider preferences ([c1a2674](https://github.com/snfx-johaver/snfx-online/commit/c1a2674e1f237b9ff1fa977f9797d785f9bbef54))
* **frost:** persist widget layouts per account ([4f6ba39](https://github.com/snfx-johaver/snfx-online/commit/4f6ba39974932227106478014cd80251fa72c63d))
* **frost:** preserve terse voice intent ([a4b46dc](https://github.com/snfx-johaver/snfx-online/commit/a4b46dc8ad4284ef561332886cdca2d1ed118eac))
* **frost:** preserve truthful home metrics ([874ac1c](https://github.com/snfx-johaver/snfx-online/commit/874ac1c1c5178818e44cfc37866146e6f81b88f1))
* **frost:** preserve voice and task continuity ([b09a44a](https://github.com/snfx-johaver/snfx-online/commit/b09a44ab6273eb584eb69002120cceb49c3a3b5c))
* **frost:** preserve widget layout and truthful accessible states ([c7a3086](https://github.com/snfx-johaver/snfx-online/commit/c7a308692507e7d3b99304256ddb223d005ff9b1))
* **frost:** prevent weather clipping in crowded widget rails ([afe919f](https://github.com/snfx-johaver/snfx-online/commit/afe919f1aabce0c190af8d5a9c19861f090f58d6))
* **frost:** provide fresh timezone-aware clock answers ([831c498](https://github.com/snfx-johaver/snfx-online/commit/831c498279efad85f343cf2dea58af166480f819))
* **frost:** recognize widget command aliases ([80b0676](https://github.com/snfx-johaver/snfx-online/commit/80b06768d9bdc4b6a72a001db402ae9d65de64fb))
* **frost:** recover and persist OpenClaw conversations ([8e9cf71](https://github.com/snfx-johaver/snfx-online/commit/8e9cf71d228d16a949d1b431bc4f2f4bc70fa362))
* **frost:** refresh csrf and fit routing detail ([a865abf](https://github.com/snfx-johaver/snfx-online/commit/a865abf586c3fca634fe94ef7a3563c68fd00b22))
* **frost:** refresh restored widget assets ([e24b861](https://github.com/snfx-johaver/snfx-online/commit/e24b861663b5bbfb2c0ca5297aae3a1e62812a51))
* **frost:** repair command centre regressions ([f6eb3b1](https://github.com/snfx-johaver/snfx-online/commit/f6eb3b1d94b214e53b17835fde5c6cc940103d58))
* **frost:** repair standalone widgets and request flow ([4fe401c](https://github.com/snfx-johaver/snfx-online/commit/4fe401c48ceb48a99980a5c2f1d0bce6c3d2cbc9))
* **frost:** require verified home control receipts ([98a02ec](https://github.com/snfx-johaver/snfx-online/commit/98a02ece5af884429f5432582f797bb87b877fe8))
* **frost:** restore realtime and browser follow-ups ([e4e8539](https://github.com/snfx-johaver/snfx-online/commit/e4e853949760f665e73587106aa1ff585385bae4))
* **frost:** restore reliable agent interactions ([fcd7a6d](https://github.com/snfx-johaver/snfx-online/commit/fcd7a6d98e3dba0552964d1653f9919643f86d74))
* **frost:** resume chats from history drawer ([7941452](https://github.com/snfx-johaver/snfx-online/commit/79414524f8a593495b2af65226b54f8bbf56bc22))
* **frost:** route agent status through private context ([12ec607](https://github.com/snfx-johaver/snfx-online/commit/12ec6078b33cd2b59fe2f5b1e97c2a62a58facaf))
* **frost:** route browser requests and raise task console ([0314e14](https://github.com/snfx-johaver/snfx-online/commit/0314e1468eb1dc74895ec8a55116cd128739beb1))
* **frost:** route controls and widget intents ([11374f9](https://github.com/snfx-johaver/snfx-online/commit/11374f9f22bdb0bd92dd3b6690afa10ceec79038))
* **frost:** route home controls through live MCP tools ([28fa31f](https://github.com/snfx-johaver/snfx-online/commit/28fa31f00e159f653af7050254c691c67b6dfa57))
* **frost:** separate request flow and prioritize mobile chat ([9a00dff](https://github.com/snfx-johaver/snfx-online/commit/9a00dff1c2996038edb6d3659462c73eb36bc1e1))
* **frost:** stop failed realtime voice loops ([bdb2936](https://github.com/snfx-johaver/snfx-online/commit/bdb2936af1090533434dada206e62c2b034f1a30))
* **frost:** tighten Home Assistant widget layout ([2bfad02](https://github.com/snfx-johaver/snfx-online/commit/2bfad02a5805ef85b652ba9849928eb75e52d34b))
* **frost:** unify conversation toolbar ([0a052fe](https://github.com/snfx-johaver/snfx-online/commit/0a052fe85f5ac310a0978ae2ba787aa531ed7b94))
* keep Talk streams alive and clear Frost on logout ([029dedd](https://github.com/snfx-johaver/snfx-online/commit/029dedda74c81d4f604cc495dd34e4ff535a7366))
* **kometa:** improve galaxy framing and controls ([ebb2c24](https://github.com/snfx-johaver/snfx-online/commit/ebb2c242a161a7e42e607378c9328e376925466b))
* **kometa:** source movie galaxy from Plex ([ed0a4e0](https://github.com/snfx-johaver/snfx-online/commit/ed0a4e0c37b009fe238b67208449dd82aa84b4b5))
* **mcp:** enable tools for voice turns ([353793b](https://github.com/snfx-johaver/snfx-online/commit/353793b37d0791682bd102c0bcd83d8758081859))
* **mcp:** guide local home control tools ([86412c7](https://github.com/snfx-johaver/snfx-online/commit/86412c776b46e3cdf1279eff52aafc1b376deaa0))
* **mcp:** verify home assistant actions ([bfc1a8e](https://github.com/snfx-johaver/snfx-online/commit/bfc1a8eede0bb43dd93119a7f29c14cad368a315))
* **openclaw:** accept verified terminal replies ([8ce8b43](https://github.com/snfx-johaver/snfx-online/commit/8ce8b4373c6ac978d8a9c7474a0e1928a902e6ad))
* **openclaw:** deliver site grounding in turns ([fdb0ff7](https://github.com/snfx-johaver/snfx-online/commit/fdb0ff7904e816def4fff39f7ef5dffddefa6785))
* **openclaw:** expose contract tools to actions ([997dac8](https://github.com/snfx-johaver/snfx-online/commit/997dac8cf2dfd4ce655c71b9ab51c63cbcf299bc))
* **openclaw:** match SearXNG runtime schema ([3a5cce9](https://github.com/snfx-johaver/snfx-online/commit/3a5cce96e95db2219db00ca203d6e06278b1bbcd))
* **openclaw:** parse decorated host versions ([cbcf7ee](https://github.com/snfx-johaver/snfx-online/commit/cbcf7eef335fc0cede282cbe56b4045d3f0e3714))
* **openclaw:** preserve agent boards on silent replies ([49a7051](https://github.com/snfx-johaver/snfx-online/commit/49a70517c3e206a8c5807609dcd9a9a20a4d92ba))
* **openclaw:** preserve execution receipts ([aa5f380](https://github.com/snfx-johaver/snfx-online/commit/aa5f3801f9c8247e7223d8e92cd3e7b116201a45))
* **openclaw:** preserve plugin include layout ([d8fdd26](https://github.com/snfx-johaver/snfx-online/commit/d8fdd263643311fcb0ac1e58181ff6cf1696a557))
* **openclaw:** scope task sessions to agents ([672e527](https://github.com/snfx-johaver/snfx-online/commit/672e52728330d22b251f2efded0671472dcf772d))
* **openclaw:** support lowercase live agent ids ([1c28ee4](https://github.com/snfx-johaver/snfx-online/commit/1c28ee4e9131c8e0fd156a30a7a23811f2def752))
* **rag:** validate and rebuild embeddings on enable ([2d5b94b](https://github.com/snfx-johaver/snfx-online/commit/2d5b94b5223a5afe5a55b9a8632f5aee8c5282e4))
* restore Frost chat launcher ([4d5da51](https://github.com/snfx-johaver/snfx-online/commit/4d5da51e2323ab62246f68ece0248132c970cf9a))
* **runtime:** pin validated Node image ([1876c98](https://github.com/snfx-johaver/snfx-online/commit/1876c9877cebf7dfd900c79beef46450c8d0b63c))
* **scene:** keep fox opaque during startup reveal ([5d6d9b0](https://github.com/snfx-johaver/snfx-online/commit/5d6d9b031fe96ac4b55cdd91468962dc28aadc52))
* **scene:** restore October visual baseline ([06be7f3](https://github.com/snfx-johaver/snfx-online/commit/06be7f35e9b898b529c3aa7deb0e8e2673c10e2a))
* **schema:** backfill Frost agent role keys ([cba015c](https://github.com/snfx-johaver/snfx-online/commit/cba015c225b1b5ebb62b4002b66f39311a1397cd))
* **security:** fail closed on untyped board actions ([504b643](https://github.com/snfx-johaver/snfx-online/commit/504b643a1dafaea849695f277a5b3d2b1d8a8007))
* **server:** isolate Plex poster rate limits ([6d06819](https://github.com/snfx-johaver/snfx-online/commit/6d06819d46d488da73131ab348b33bcfd79a3477))
* **social:** link blogs when scheduling drafts ([2c8cf0c](https://github.com/snfx-johaver/snfx-online/commit/2c8cf0c7ed088ef9dba180fbd557eb14cded8c07))
* **theme:** keep light scene stable on scroll ([badd03e](https://github.com/snfx-johaver/snfx-online/commit/badd03e0cb4632d235ab1e82b84123dc0cf87a10))
* **theme:** redraw reduced-motion scene ([d9cbf20](https://github.com/snfx-johaver/snfx-online/commit/d9cbf20a748cf157170f33226d86270663f9a977))
* **theme:** restore foreground surface layering ([80d2e8d](https://github.com/snfx-johaver/snfx-online/commit/80d2e8d18f44f0d890ba48175827ac84f6a80f48))
* **theme:** restore readable light surfaces ([a6067ff](https://github.com/snfx-johaver/snfx-online/commit/a6067ffbf6a60b05088ef0acf0f56c8092565a80))
* **ui:** fit architecture hierarchy and enable Frost mic by default ([7cfc1ba](https://github.com/snfx-johaver/snfx-online/commit/7cfc1ba50f739e24bb1f2928ec6f77c1e19a746d))
* **ui:** fit contact links on phones ([14daf88](https://github.com/snfx-johaver/snfx-online/commit/14daf882762286addec0556ac5ff7f02d592ab88))
* **ui:** improve dropdown and status readability ([2a35833](https://github.com/snfx-johaver/snfx-online/commit/2a35833212b2e66bb709b6daa86ac0add6d94077))
* **ui:** make light dashboards evidence-based ([87a6e50](https://github.com/snfx-johaver/snfx-online/commit/87a6e50d175b86f6cb5735517d5c4964d75d023e))
* **ui:** make light dashboards evidence-based ([24a4c51](https://github.com/snfx-johaver/snfx-online/commit/24a4c51bc80dc976d05f2040850dbd5f969cf164))
* **ui:** reconcile responsive dashboard behavior ([a8f00aa](https://github.com/snfx-johaver/snfx-online/commit/a8f00aae05508db95fb08f5f7909abd22e38a149))
* **ui:** refine mobile scheduler and architecture ([d7e3251](https://github.com/snfx-johaver/snfx-online/commit/d7e32518978c692a28abf5939ee25f8e86eff816))
* **ui:** simplify light architecture view ([4cd36cf](https://github.com/snfx-johaver/snfx-online/commit/4cd36cfd406c44d0150eb093d12bd3af19d9c1f6))
* **ui:** tighten sections and clarify architecture menu ([b0e4904](https://github.com/snfx-johaver/snfx-online/commit/b0e49045dd2816d4a81c58d37dc1dfbf2dfc7e69))
* **voice:** recognize office Joris aliases ([783b9ff](https://github.com/snfx-johaver/snfx-online/commit/783b9ff442053a9f0e85d6c962b8f14c085db77e))
* **voice:** restore silence-safe decoding ([f5ea94a](https://github.com/snfx-johaver/snfx-online/commit/f5ea94aceee5c9b6bfe3c648cac75d0279012c96))


### Performance

* cap minimal scene rendering ([d8b5e5a](https://github.com/snfx-johaver/snfx-online/commit/d8b5e5aaf3bc8957becad08b81a06abb13301c35))
* **frost:** reduce home widget polling ([b868f92](https://github.com/snfx-johaver/snfx-online/commit/b868f922163e3d7831ac53ee897c21466aa1719e))
* **kometa:** cache immutable Plex posters ([4e4b580](https://github.com/snfx-johaver/snfx-online/commit/4e4b58034eaf7f50a29aa3e5f48b7fcfd8699b9a))
* reduce low-end scene workload ([becf079](https://github.com/snfx-johaver/snfx-online/commit/becf079af341145bcfe6bd255d5c5cd272c80d8f))
* simplify minimal hero rendering ([b9e2bc9](https://github.com/snfx-johaver/snfx-online/commit/b9e2bc9aba4e8098c5d902d264e4ce317c4d015b))


### Changed

* **envoy:** remove agntdata integration ([eca5326](https://github.com/snfx-johaver/snfx-online/commit/eca532636f5ae2f5a322ff68f535ee2bf6a15f0a))
* **site:** rename Architecture section to Grid ([932e902](https://github.com/snfx-johaver/snfx-online/commit/932e9027a6ef9a121209895c0b6bbee6d19e3a73))


### Documentation

* add deployed codebase audit ([a0b6803](https://github.com/snfx-johaver/snfx-online/commit/a0b680363572707d2f7df8d935358b92d20dde18))
* align CI and storage contracts ([46efb74](https://github.com/snfx-johaver/snfx-online/commit/46efb74a7ed6352a288fd236d6c19baf7ae09795))
* **architecture:** show current platform status ([ce6ff8b](https://github.com/snfx-johaver/snfx-online/commit/ce6ff8b934f806dee0a3ba7ed5e66efce68e0a34))
* **frost:** describe grounded chat routing ([38a1e05](https://github.com/snfx-johaver/snfx-online/commit/38a1e052a021336f94f905025a285bf6fa70172c))
* **openclaw:** document combined plugin tests ([292396b](https://github.com/snfx-johaver/snfx-online/commit/292396b21aa8dd000c67af6e2411eb5bfb196fc3))
* **openclaw:** require board hook access ([1fc2c44](https://github.com/snfx-johaver/snfx-online/commit/1fc2c44d91bd0d6c7ee5f0f897d4cb233a277030))
* **readme:** document runtime policy coverage ([6241102](https://github.com/snfx-johaver/snfx-online/commit/6241102cb15044d3f503a37f151e5794c4c5976f))
* record HA hub migration completion ([21cc72e](https://github.com/snfx-johaver/snfx-online/commit/21cc72e89e4a3f5908517ef94f862d37281fc6a5))
* record Scout knowledge sync hook ([79d9f3a](https://github.com/snfx-johaver/snfx-online/commit/79d9f3a38450154bd7674a824e00f2d65762c4e5))
* record search-context security finding ([70f0ff4](https://github.com/snfx-johaver/snfx-online/commit/70f0ff4184e883a7068e59e811079743780521db))
* register Frost mode bar assets ([6dfc479](https://github.com/snfx-johaver/snfx-online/commit/6dfc479c2ff2c39250a070a92b6eab3b2f6b25db))
* retain corrected audit in combined rollout ([ca17441](https://github.com/snfx-johaver/snfx-online/commit/ca17441dfd9a1f54025aec7cb1ae02cf0772be93))
* **tests:** document status honesty coverage ([677165b](https://github.com/snfx-johaver/snfx-online/commit/677165b50f5d2884bd5856c5f7e16c3e546d682d))


### Maintenance

* merge origin main release ([f48db61](https://github.com/snfx-johaver/snfx-online/commit/f48db614d731c45fef067d4e9ec151c728b958e1))
* **sync:** merge v5.31.0 baseline ([c84791b](https://github.com/snfx-johaver/snfx-online/commit/c84791bdf87add0b41cabe4621274d6e274ee65a))
* **theme:** refresh stylesheet cache key ([e60fefb](https://github.com/snfx-johaver/snfx-online/commit/e60fefb470b2f4887e15a11da660ab7d4b493315))

## [5.31.0](https://github.com/snfx-johaver/snfx-online/compare/v5.30.1...v5.31.0) (2026-10-08)


### Added

* **kometa:** track the kometa-runner sidecar in git ([02ab144](https://github.com/snfx-johaver/snfx-online/commit/02ab144408becf3b16e3e9402d436b4762fd96b5))

## [5.30.1](https://github.com/snfx-johaver/snfx-online/compare/v5.30.0...v5.30.1) (2026-10-08)


### Fixed

* **deps:** bump proxy-addr, compression and qs to clear audit advisories ([3a62b1c](https://github.com/snfx-johaver/snfx-online/commit/3a62b1c0eefe88a6d4c53c99065777f697b14cbe))

## [5.30.0](https://github.com/snfx-johaver/snfx-online/compare/v5.29.17...v5.30.0) (2026-10-01)


### Added

* **voice:** add OpenClaw Talk streaming ([25c48fe](https://github.com/snfx-johaver/snfx-online/commit/25c48fe31f7a4226e05eb6072c495ea66d33cf32))

## [5.29.17](https://github.com/snfx-johaver/snfx-online/compare/v5.29.16...v5.29.17) (2026-09-21)


### Fixed

* **tests:** measure stripper damage in lines, not comment-inflated chars ([1ea4255](https://github.com/snfx-johaver/snfx-online/commit/1ea425542312d8d21c1b947203c1625fe0afbb86))

## [5.29.16](https://github.com/snfx-johaver/snfx-online/compare/v5.29.15...v5.29.16) (2026-09-21)


### Documentation

* **gateway:** record the out-of-process probe trap and fix a version claim ([54defbe](https://github.com/snfx-johaver/snfx-online/commit/54defbe2bcecaae796c9f6fd0f51467abcd38532))


### Maintenance

* **compose:** declare an explicit stop_grace_period on both services ([6829331](https://github.com/snfx-johaver/snfx-online/commit/68293319b63eebac846a7e6d8b81eb88fbd483b0)), closes [#250](https://github.com/snfx-johaver/snfx-online/issues/250)

## [5.29.15](https://github.com/snfx-johaver/snfx-online/compare/v5.29.14...v5.29.15) (2026-09-21)


### Fixed

* **server:** handle SIGTERM so a deploy exits 143 instead of being SIGKILLed ([59afbe7](https://github.com/snfx-johaver/snfx-online/commit/59afbe7d9414bdb2e8f47f79b8c0cde7af1bf48b))

## [5.29.14](https://github.com/snfx-johaver/snfx-online/compare/v5.29.13...v5.29.14) (2026-09-18)


### Fixed

* **gateway:** apply data/settings.json to the runtime env at startup ([#248](https://github.com/snfx-johaver/snfx-online/issues/248)) ([b4e8238](https://github.com/snfx-johaver/snfx-online/commit/b4e823867342acf9135ff93337bcc837e56479af))

## [5.29.13](https://github.com/snfx-johaver/snfx-online/compare/v5.29.12...v5.29.13) (2026-09-18)

## [5.29.12](https://github.com/snfx-johaver/snfx-online/compare/v5.29.11...v5.29.12) (2026-09-18)


### Documentation

* **agents:** add measurement traps 24 and 25 ([#246](https://github.com/snfx-johaver/snfx-online/issues/246)) ([aeb47e8](https://github.com/snfx-johaver/snfx-online/commit/aeb47e895d011583d2f17b61464f730b3b91bedf))

## [5.29.11](https://github.com/snfx-johaver/snfx-online/compare/v5.29.10...v5.29.11) (2026-09-18)


### Documentation

* **front-door:** record the measured ACME shadowing hazard on port 80 ([#245](https://github.com/snfx-johaver/snfx-online/issues/245)) ([7df05f8](https://github.com/snfx-johaver/snfx-online/commit/7df05f8ae064e12cc6a73c0526dacab58a271413))

## [5.29.10](https://github.com/snfx-johaver/snfx-online/compare/v5.29.9...v5.29.10) (2026-09-18)


### Maintenance

* remove o2cloud.nl references ahead of domain cancellation ([#244](https://github.com/snfx-johaver/snfx-online/issues/244)) ([0485c39](https://github.com/snfx-johaver/snfx-online/commit/0485c3938c4b80ca6d7596f326df13af9856bf15))

## [5.29.9](https://github.com/snfx-johaver/snfx-online/compare/v5.29.8...v5.29.9) (2026-09-18)


### Fixed

* **architecture:** make the Architecture section readable in both themes ([#242](https://github.com/snfx-johaver/snfx-online/issues/242)) ([7ec2f43](https://github.com/snfx-johaver/snfx-online/commit/7ec2f43c1ba772057a300a802dba81efdff803a2)), closes [#f0f0f5](https://github.com/snfx-johaver/snfx-online/issues/f0f0f5) [#e4e4](https://github.com/snfx-johaver/snfx-online/issues/e4e4) [#dcdce6](https://github.com/snfx-johaver/snfx-online/issues/dcdce6) [#f7f7](https://github.com/snfx-johaver/snfx-online/issues/f7f7)

## [5.29.8](https://github.com/snfx-johaver/snfx-online/compare/v5.29.7...v5.29.8) (2026-09-18)


### Documentation

* add root AGENTS.md with the measurement-trap register ([#241](https://github.com/snfx-johaver/snfx-online/issues/241)) ([78933c1](https://github.com/snfx-johaver/snfx-online/commit/78933c18e65866c9a56ba554f4d119b5b67845c6))

## [5.29.7](https://github.com/snfx-johaver/snfx-online/compare/v5.29.6...v5.29.7) (2026-09-18)

## [5.29.6](https://github.com/snfx-johaver/snfx-online/compare/v5.29.5...v5.29.6) (2026-09-18)


### Documentation

* **tests:** correct the 404 page size at soft-404.js:314 and name its instrument ([#240](https://github.com/snfx-johaver/snfx-online/issues/240)) ([50d6771](https://github.com/snfx-johaver/snfx-online/commit/50d6771620a57e4aec7ec8de40f2f425211c41eb))

## [5.29.5](https://github.com/snfx-johaver/snfx-online/compare/v5.29.4...v5.29.5) (2026-09-18)

## [5.29.4](https://github.com/snfx-johaver/snfx-online/compare/v5.29.3...v5.29.4) (2026-09-17)


### Documentation

* **tests:** attach provenance to numeric claims in two test headers ([#237](https://github.com/snfx-johaver/snfx-online/issues/237)) ([5b4adbf](https://github.com/snfx-johaver/snfx-online/commit/5b4adbfc7e2e650bc5d19a78319ebef43b346170))

## [5.29.3](https://github.com/snfx-johaver/snfx-online/compare/v5.29.2...v5.29.3) (2026-09-17)


### Fixed

* **tests:** retry and verify the mutation-harness restore write ([#236](https://github.com/snfx-johaver/snfx-online/issues/236)) ([c93a49f](https://github.com/snfx-johaver/snfx-online/commit/c93a49fe3cd03eca8e4e1e6219d8a36232083065)), closes [#232](https://github.com/snfx-johaver/snfx-online/issues/232)

## [5.29.2](https://github.com/snfx-johaver/snfx-online/compare/v5.29.1...v5.29.2) (2026-09-17)


### Fixed

* **css:** stop style.css :root overrides from defeating the light theme ([#235](https://github.com/snfx-johaver/snfx-online/issues/235)) ([7369c41](https://github.com/snfx-johaver/snfx-online/commit/7369c41fd353c80635419902cfbb1808b9b82131)), closes [#1a1a2](https://github.com/snfx-johaver/snfx-online/issues/1a1a2) [#233](https://github.com/snfx-johaver/snfx-online/issues/233)

## [5.29.1](https://github.com/snfx-johaver/snfx-online/compare/v5.29.0...v5.29.1) (2026-09-17)

## [5.29.0](https://github.com/snfx-johaver/snfx-online/compare/v5.28.1...v5.29.0) (2026-09-17)


### Added

* **architecture:** self-rendering Architecture section with live, honest status ([#231](https://github.com/snfx-johaver/snfx-online/issues/231)) ([46cc990](https://github.com/snfx-johaver/snfx-online/commit/46cc9903e23d30d0d6a977853b52364e7d7ca264))

## [5.28.1](https://github.com/snfx-johaver/snfx-online/compare/v5.28.0...v5.28.1) (2026-09-17)


### Fixed

* **routes:** serve the TubeQR page at /apps/tubeqr and /apps/tubeqr/ ([#230](https://github.com/snfx-johaver/snfx-online/issues/230)) ([a3f05e8](https://github.com/snfx-johaver/snfx-online/commit/a3f05e8e3326b4c9cc5285cff94bfd8ffee5392e))

## [5.28.0](https://github.com/snfx-johaver/snfx-online/compare/v5.27.0...v5.28.0) (2026-09-17)


### Added

* **chat:** call MCP hub tools from chat, granted per provider ([#229](https://github.com/snfx-johaver/snfx-online/issues/229)) ([5685caa](https://github.com/snfx-johaver/snfx-online/commit/5685caaf3e7ed19f5b01d1d2fcb8b4abfcaa11f7)), closes [#227](https://github.com/snfx-johaver/snfx-online/issues/227) [#227](https://github.com/snfx-johaver/snfx-online/issues/227)

## [5.27.0](https://github.com/snfx-johaver/snfx-online/compare/v5.26.4...v5.27.0) (2026-09-17)


### Added

* **social:** warn when a post is scheduled past the LinkedIn token expiry ([#227](https://github.com/snfx-johaver/snfx-online/issues/227)) ([bede6c1](https://github.com/snfx-johaver/snfx-online/commit/bede6c167e9dc5539e5e3d45a8369798ecc5a46b))

## [5.26.4](https://github.com/snfx-johaver/snfx-online/compare/v5.26.3...v5.26.4) (2026-09-17)


### Fixed

* **tests:** make the mutation harnesses safe to cancel, and refuse to start on a dirty target ([#228](https://github.com/snfx-johaver/snfx-online/issues/228)) ([f1fcb48](https://github.com/snfx-johaver/snfx-online/commit/f1fcb48c4c8edcdd1acb7cc7e5974e1e58a84378))

## [5.26.3](https://github.com/snfx-johaver/snfx-online/compare/v5.26.2...v5.26.3) (2026-09-17)


### Fixed

* **social:** key calendar dots by the local day, not the UTC day ([#226](https://github.com/snfx-johaver/snfx-online/issues/226)) ([52773a4](https://github.com/snfx-johaver/snfx-online/commit/52773a4ebfe54daa454f4fecafdfb478229065ca)), closes [#221](https://github.com/snfx-johaver/snfx-online/issues/221)

## [5.26.2](https://github.com/snfx-johaver/snfx-online/compare/v5.26.1...v5.26.2) (2026-09-17)


### Fixed

* **social:** refuse an expired LinkedIn token instead of faking a refresh ([#225](https://github.com/snfx-johaver/snfx-online/issues/225)) ([79efb64](https://github.com/snfx-johaver/snfx-online/commit/79efb64e69e5e5867b73eb20d144a60e0b0e6396)), closes [#223](https://github.com/snfx-johaver/snfx-online/issues/223)

## [5.26.1](https://github.com/snfx-johaver/snfx-online/compare/v5.26.0...v5.26.1) (2026-09-17)


### Fixed

* **social:** make double-posting to LinkedIn structurally impossible ([#223](https://github.com/snfx-johaver/snfx-online/issues/223)) ([fa410ee](https://github.com/snfx-johaver/snfx-online/commit/fa410eebca9e5d5c2edc8fec859913ff56f537ef)), closes [#219](https://github.com/snfx-johaver/snfx-online/issues/219)

## [5.26.0](https://github.com/snfx-johaver/snfx-online/compare/v5.25.9...v5.26.0) (2026-09-17)


### Added

* **frost:** one tile per Council role, WORK/PRIVATE split inside the role view ([#224](https://github.com/snfx-johaver/snfx-online/issues/224)) ([2aadfb0](https://github.com/snfx-johaver/snfx-online/commit/2aadfb00c592c4192b4fc3e4b0d9e5c2a561333c))

## [5.25.9](https://github.com/snfx-johaver/snfx-online/compare/v5.25.8...v5.25.9) (2026-09-17)


### Fixed

* **social:** send scheduled posts as an instant, not a bare local datetime ([#222](https://github.com/snfx-johaver/snfx-online/issues/222)) ([d338730](https://github.com/snfx-johaver/snfx-online/commit/d338730a0ff58165129e2655161634121902d0c5))

## [5.25.8](https://github.com/snfx-johaver/snfx-online/compare/v5.25.7...v5.25.8) (2026-09-17)


### Fixed

* **search:** bound the SearXNG request, the body read, and the search context ([#221](https://github.com/snfx-johaver/snfx-online/issues/221)) ([238fce9](https://github.com/snfx-johaver/snfx-online/commit/238fce982a9006e2cd15411582fb7905da8c2d50))

## [5.25.7](https://github.com/snfx-johaver/snfx-online/compare/v5.25.6...v5.25.7) (2026-09-17)


### Documentation

* **release:** record that the timeout evidence is wall-clock, not job time ([#220](https://github.com/snfx-johaver/snfx-online/issues/220)) ([60ab480](https://github.com/snfx-johaver/snfx-online/commit/60ab48067651e352c87be73da1df4fde960decce))

## [5.25.6](https://github.com/snfx-johaver/snfx-online/compare/v5.25.5...v5.25.6) (2026-09-17)


### Fixed

* **social:** publish a scheduled cross-post's blog row when it goes out ([#219](https://github.com/snfx-johaver/snfx-online/issues/219)) ([8e1442e](https://github.com/snfx-johaver/snfx-online/commit/8e1442e25257233652417b91fb7b50391898d5ae))

## [5.25.5](https://github.com/snfx-johaver/snfx-online/compare/v5.25.4...v5.25.5) (2026-09-17)

## [5.25.4](https://github.com/snfx-johaver/snfx-online/compare/v5.25.3...v5.25.4) (2026-09-17)


### Fixed

* **voice:** remove the stale-snapshot class from VoiceController, de-swallow PreListener diagnostics ([#217](https://github.com/snfx-johaver/snfx-online/issues/217)) ([336e8e9](https://github.com/snfx-johaver/snfx-online/commit/336e8e9947450cbbac9f465c53466d31c37529e1))

## [5.25.3](https://github.com/snfx-johaver/snfx-online/compare/v5.25.2...v5.25.3) (2026-09-17)


### Fixed

* **speech:** catch decoder loops that cycle a small vocabulary ([#215](https://github.com/snfx-johaver/snfx-online/issues/215)) ([3c410a4](https://github.com/snfx-johaver/snfx-online/commit/3c410a41a4d01316f004a7926ef8b2d3781a8a1c))

## [5.25.2](https://github.com/snfx-johaver/snfx-online/compare/v5.25.1...v5.25.2) (2026-09-17)

## [5.25.1](https://github.com/snfx-johaver/snfx-online/compare/v5.25.0...v5.25.1) (2026-09-17)


### Fixed

* **frost:** bound the web search fetch, and make the toggle state legible ([#212](https://github.com/snfx-johaver/snfx-online/issues/212)) ([6037fff](https://github.com/snfx-johaver/snfx-online/commit/6037fffccfccb0b6ac28da08fda50338e3d58b5f))

## [5.25.0](https://github.com/snfx-johaver/snfx-online/compare/v5.24.13...v5.25.0) (2026-09-17)


### Added

* **admin:** tell the author which fields the public will get empty ([5df638e](https://github.com/snfx-johaver/snfx-online/commit/5df638ebc437db258849f4df5b5d71708f5384d7))
* **admin:** warn the blog author which fields the public copy will lose ([#207](https://github.com/snfx-johaver/snfx-online/issues/207)) ([bb9806b](https://github.com/snfx-johaver/snfx-online/commit/bb9806b9a37c89df38239014c0101bc19832fc31))
* **kometa:** draw one poster per title and fly to it in 3D ([#199](https://github.com/snfx-johaver/snfx-online/issues/199)) ([35bc7f2](https://github.com/snfx-johaver/snfx-online/commit/35bc7f299030034f0cf283f429fa31562d1bcb8e)), closes [#198](https://github.com/snfx-johaver/snfx-online/issues/198)


### Fixed

* **frost:** declare synopsis truncation instead of hiding it, and pin the ingest contract ([#203](https://github.com/snfx-johaver/snfx-online/issues/203)) ([e4fbef7](https://github.com/snfx-johaver/snfx-online/commit/e4fbef733a37e791e0a88f42018e992919729ed8))
* **frost:** sync frost_agents seed with live dual-context split ([#211](https://github.com/snfx-johaver/snfx-online/issues/211)) ([e42b2b8](https://github.com/snfx-johaver/snfx-online/commit/e42b2b86b29f13e19abe32a1c66074c5a68560a6))
* **guard:** replace ?v= count parity with key density and diff evidence ([51298a6](https://github.com/snfx-johaver/snfx-online/commit/51298a615be9c46bb848afad09302bae566f78a8)), closes [#199](https://github.com/snfx-johaver/snfx-online/issues/199)
* **security:** drop LAN addresses from the anonymously-served admin assets ([7137e14](https://github.com/snfx-johaver/snfx-online/commit/7137e14b537b9bcdc84045fcb6966253e3ea9c65)), closes [#202](https://github.com/snfx-johaver/snfx-online/issues/202)
* **voice:** clear the transcribing pill, bound the transcribe fetch ([#210](https://github.com/snfx-johaver/snfx-online/issues/210)) ([2786a4a](https://github.com/snfx-johaver/snfx-online/commit/2786a4af75925e7f5e85099ff9cf10e2a2bfc1b2)), closes [#196](https://github.com/snfx-johaver/snfx-online/issues/196)


### Documentation

* **front-door:** name the vantage-point rule, and say the note has no guard ([#209](https://github.com/snfx-johaver/snfx-online/issues/209)) ([19cf094](https://github.com/snfx-johaver/snfx-online/commit/19cf09477be4c797b7f8f43d7d13018f41fd804c)), closes [#208](https://github.com/snfx-johaver/snfx-online/issues/208)
* **front-door:** record why the snfx.nl http residual is a note, not a defect ([#208](https://github.com/snfx-johaver/snfx-online/issues/208)) ([9d69249](https://github.com/snfx-johaver/snfx-online/commit/9d6924938fbd977b20c6624d11e10248e3df8440))
* **guard:** name the rename false positive in the 2C refusal message ([ac267a1](https://github.com/snfx-johaver/snfx-online/commit/ac267a1521c5434c4a9f1b32169154a2e9ebee75))
* **tests:** register public-surface-static.js in the readme tree ([dd0e8e8](https://github.com/snfx-johaver/snfx-online/commit/dd0e8e89b506616ef4008d659defebdc73ae4b50))

## [5.24.13](https://github.com/snfx-johaver/snfx-online/compare/v5.24.12...v5.24.13) (2026-09-16)


### Maintenance

* **frost:** drop LAN addresses from publicly served comments ([#200](https://github.com/snfx-johaver/snfx-online/issues/200)) ([418b608](https://github.com/snfx-johaver/snfx-online/commit/418b60857ee550f66cf6247dd22cc7f00fa382a6))

## [5.24.12](https://github.com/snfx-johaver/snfx-online/compare/v5.24.11...v5.24.12) (2026-09-16)


### Fixed

* **kometa:** size the galaxy by what a collection holds, not how long it ran ([#198](https://github.com/snfx-johaver/snfx-online/issues/198)) ([129e99c](https://github.com/snfx-johaver/snfx-online/commit/129e99c82d088bcf68c0a0ba230bb0a79881561b))

## [5.24.11](https://github.com/snfx-johaver/snfx-online/compare/v5.24.10...v5.24.11) (2026-09-16)

## [5.24.10](https://github.com/snfx-johaver/snfx-online/compare/v5.24.9...v5.24.10) (2026-09-16)


### Fixed

* **deploy:** floor the wake-word check on graphs, not on names ([#195](https://github.com/snfx-johaver/snfx-online/issues/195)) ([19dcf3a](https://github.com/snfx-johaver/snfx-online/commit/19dcf3a78d3afc451bb0f6850506d90033a33c09)), closes [#194](https://github.com/snfx-johaver/snfx-online/issues/194)

## [5.24.9](https://github.com/snfx-johaver/snfx-online/compare/v5.24.8...v5.24.9) (2026-09-16)


### Fixed

* **voice:** drop Whisper decoder-loop hallucinations by segment repetition ([#196](https://github.com/snfx-johaver/snfx-online/issues/196)) ([1546640](https://github.com/snfx-johaver/snfx-online/commit/1546640fc459aabd21c3cc5350afbecd1a662dbf))

## [5.24.8](https://github.com/snfx-johaver/snfx-online/compare/v5.24.7...v5.24.8) (2026-09-16)


### Fixed

* **ci:** stop release-tag-ancestry recommending a destructive repair it cannot justify ([#193](https://github.com/snfx-johaver/snfx-online/issues/193)) ([d020088](https://github.com/snfx-johaver/snfx-online/commit/d02008858752a2765befed81ad3093c875c33042)), closes [#191](https://github.com/snfx-johaver/snfx-online/issues/191)

## [5.24.7](https://github.com/snfx-johaver/snfx-online/compare/v5.24.6...v5.24.7) (2026-09-16)


### Fixed

* **deploy:** assert the wake-word floor against the disk, not the payload ([#194](https://github.com/snfx-johaver/snfx-online/issues/194)) ([72caf9b](https://github.com/snfx-johaver/snfx-online/commit/72caf9b2432b7ad0d6810d11ea11e92d55c8a708))

## [5.24.6](https://github.com/snfx-johaver/snfx-online/compare/v5.24.5...v5.24.6) (2026-09-16)


### Fixed

* **deploy:** assert the wake-word graphs survive the deploy, and stop hand-rolled backups ([#192](https://github.com/snfx-johaver/snfx-online/issues/192)) ([cd43c75](https://github.com/snfx-johaver/snfx-online/commit/cd43c75acca40d7b1f34d8a40545184073848e45)), closes [#184](https://github.com/snfx-johaver/snfx-online/issues/184)

## [5.24.5](https://github.com/snfx-johaver/snfx-online/compare/v5.24.4...v5.24.5) (2026-09-16)

## [5.24.4](https://github.com/snfx-johaver/snfx-online/compare/v5.24.3...v5.24.4) (2026-09-16)


### Fixed

* **ci:** close the tag/main race and catch ?v= cache-key collisions ([#190](https://github.com/snfx-johaver/snfx-online/issues/190)) ([53a0b4f](https://github.com/snfx-johaver/snfx-online/commit/53a0b4f09aed8c66ce846016896ee5c794db1383)), closes [#158](https://github.com/snfx-johaver/snfx-online/issues/158)

## [5.24.3](https://github.com/snfx-johaver/snfx-online/compare/v5.24.2...v5.24.3) (2026-09-16)

## [5.24.2](https://github.com/snfx-johaver/snfx-online/compare/v5.24.1...v5.24.2) (2026-09-16)


### Documentation

* **pre-listener:** retire two rate-bound comments that outlived their truth ([#188](https://github.com/snfx-johaver/snfx-online/issues/188)) ([a9cbb7a](https://github.com/snfx-johaver/snfx-online/commit/a9cbb7aed6cf928d96a4da8353a0017a0d78091e)), closes [#184](https://github.com/snfx-johaver/snfx-online/issues/184)

## [5.24.1](https://github.com/snfx-johaver/snfx-online/compare/v5.24.0...v5.24.1) (2026-09-16)

## [5.24.0](https://github.com/snfx-johaver/snfx-online/compare/v5.23.0...v5.24.0) (2026-09-15)


### Added

* **shortlinks:** admin-managed URL shortener with a root-level /:slug redirect ([556c1ae](https://github.com/snfx-johaver/snfx-online/commit/556c1ae21a720fca5b51cf29b28ad1772081a757))


### Documentation

* **shortlinks:** record that the reserved list is derived at module load ([b207e29](https://github.com/snfx-johaver/snfx-online/commit/b207e296fc05b2b272729a7d7638a49cf67d2130))


### Maintenance

* **shortlinks:** take admin.js v52 after rebasing onto 5.22.0 ([158035a](https://github.com/snfx-johaver/snfx-online/commit/158035ae23c21178989d55c1e4acd494fcb8cb6d)), closes [#184](https://github.com/snfx-johaver/snfx-online/issues/184) [#184](https://github.com/snfx-johaver/snfx-online/issues/184)

## [5.23.0](https://github.com/snfx-johaver/snfx-online/compare/v5.22.0...v5.23.0) (2026-09-15)


### Added

* **kometa:** add the Media Galaxy, a navigable star map of collections ([23c6a18](https://github.com/snfx-johaver/snfx-online/commit/23c6a185848a034cfe7e80828abb39700dd5f327))

## [5.22.0](https://github.com/snfx-johaver/snfx-online/compare/v5.21.0...v5.22.0) (2026-09-15)


### Added

* **voice:** replace the wake word model with speech-then-confirm ([#184](https://github.com/snfx-johaver/snfx-online/issues/184)) ([f194b7e](https://github.com/snfx-johaver/snfx-online/commit/f194b7ee03f7968b3b7798fb4a3c2ddca05272cc)), closes [#180](https://github.com/snfx-johaver/snfx-online/issues/180)

## [5.21.0](https://github.com/snfx-johaver/snfx-online/compare/v5.20.1...v5.21.0) (2026-09-15)


### Added

* **frost:** add Stack Pulse vitals panel to the command centre ([d860b05](https://github.com/snfx-johaver/snfx-online/commit/d860b05c75c6040e87dd1742045a6a60e0cb0ee2))

## [5.20.1](https://github.com/snfx-johaver/snfx-online/compare/v5.20.0...v5.20.1) (2026-09-15)


### Fixed

* **voice:** arm the microphone at page load so the wake word can hear ([e55ba7d](https://github.com/snfx-johaver/snfx-online/commit/e55ba7d5031355a281477df2e6283cd308196e83))

## [5.20.0](https://github.com/snfx-johaver/snfx-online/compare/v5.19.0...v5.20.0) (2026-09-15)


### Added

* **wakeword:** pair RMS energy with the score in the wake word corpus ([06a8e75](https://github.com/snfx-johaver/snfx-online/commit/06a8e75e99d01c37a9f00944a5876ab33129ae84))

## [5.19.0](https://github.com/snfx-johaver/snfx-online/compare/v5.18.0...v5.19.0) (2026-09-15)


### Added

* **voice:** make the end-of-utterance wait tunable and raise its default ([#180](https://github.com/snfx-johaver/snfx-online/issues/180)) ([5e35f69](https://github.com/snfx-johaver/snfx-online/commit/5e35f698e167f6ecf5b6caae444ed57bb16a3f2a))

## [5.18.0](https://github.com/snfx-johaver/snfx-online/compare/v5.17.4...v5.18.0) (2026-09-15)


### Added

* **voice:** route spoken chat turns by voiceChatProvider ([#179](https://github.com/snfx-johaver/snfx-online/issues/179)) ([1d14db1](https://github.com/snfx-johaver/snfx-online/commit/1d14db1e968725741e7160302e53feedc5df3a50))

## [5.17.4](https://github.com/snfx-johaver/snfx-online/compare/v5.17.3...v5.17.4) (2026-09-15)


### Fixed

* dispatch the chat turn exactly once, and make the wake-word rule fail safe ([#178](https://github.com/snfx-johaver/snfx-online/issues/178)) ([7e0522f](https://github.com/snfx-johaver/snfx-online/commit/7e0522fbc8f00da454f5bab523e864f31dd5bb6e))

## [5.17.3](https://github.com/snfx-johaver/snfx-online/compare/v5.17.2...v5.17.3) (2026-09-15)


### Fixed

* serialise xtts synthesis so concurrent turns stop sharing audio ([#177](https://github.com/snfx-johaver/snfx-online/issues/177)) ([6c504b9](https://github.com/snfx-johaver/snfx-online/commit/6c504b984b904fcc119d712bdaf31437ecd2ff8e))

## [5.17.2](https://github.com/snfx-johaver/snfx-online/compare/v5.17.1...v5.17.2) (2026-09-15)


### Fixed

* serialise TTS synthesis to one request in flight ([#176](https://github.com/snfx-johaver/snfx-online/issues/176)) ([fd30aaa](https://github.com/snfx-johaver/snfx-online/commit/fd30aaada22423a8f806e111958c04a0bcb83c1f))

## [5.17.1](https://github.com/snfx-johaver/snfx-online/compare/v5.17.0...v5.17.1) (2026-09-15)


### Fixed

* clear transcribing before dispatch and restore chunk separator ([#175](https://github.com/snfx-johaver/snfx-online/issues/175)) ([bb7560b](https://github.com/snfx-johaver/snfx-online/commit/bb7560bc1d5fafdba2faf20165c355072f5e8a64))

## [5.17.0](https://github.com/snfx-johaver/snfx-online/compare/v5.16.3...v5.17.0) (2026-09-15)


### Added

* **voice:** stream partial transcripts while the user is still speaking ([#174](https://github.com/snfx-johaver/snfx-online/issues/174)) ([605492b](https://github.com/snfx-johaver/snfx-online/commit/605492b540941ab107cb5c4fb472101482035e74))

## [5.16.3](https://github.com/snfx-johaver/snfx-online/compare/v5.16.2...v5.16.3) (2026-09-15)


### Fixed

* **voice:** never dispatch a voice turn twice on timeout ([#173](https://github.com/snfx-johaver/snfx-online/issues/173)) ([bca8bba](https://github.com/snfx-johaver/snfx-online/commit/bca8bba30594c037aeab172b45276c5fe581a229))

## [5.16.2](https://github.com/snfx-johaver/snfx-online/compare/v5.16.1...v5.16.2) (2026-09-14)


### Fixed

* **tts:** show when the voice degrades, and stop the probe inventing failures ([#172](https://github.com/snfx-johaver/snfx-online/issues/172)) ([0ee19d3](https://github.com/snfx-johaver/snfx-online/commit/0ee19d3a8ea7fc694f7c3a3e0a77412ce77e4866))

## [5.16.1](https://github.com/snfx-johaver/snfx-online/compare/v5.16.0...v5.16.1) (2026-09-14)


### Fixed

* **tts:** do not speak emoji aloud, but keep them in the transcript ([#171](https://github.com/snfx-johaver/snfx-online/issues/171)) ([3c3d1e8](https://github.com/snfx-johaver/snfx-online/commit/3c3d1e80d3abd96bacb6b5df9c0f639836e617de))

## [5.16.0](https://github.com/snfx-johaver/snfx-online/compare/v5.15.0...v5.16.0) (2026-09-14)


### Added

* **chat:** runtime AI provider switching with localStorage persistence ([#170](https://github.com/snfx-johaver/snfx-online/issues/170)) ([a2df5ae](https://github.com/snfx-johaver/snfx-online/commit/a2df5ae199ed00eeaabb98f9dce1f668b64deaf6))

## [5.15.0](https://github.com/snfx-johaver/snfx-online/compare/v5.14.1...v5.15.0) (2026-09-14)


### Added

* **voice:** decouple TTS/STT provider selection from chat provider ([#169](https://github.com/snfx-johaver/snfx-online/issues/169)) ([1e239ee](https://github.com/snfx-johaver/snfx-online/commit/1e239eecca80646e860746f0cb8bcc76cd618bb1))

## [5.14.1](https://github.com/snfx-johaver/snfx-online/compare/v5.14.0...v5.14.1) (2026-09-14)


### Fixed

* **openclaw:** request read scope for agent replies ([#168](https://github.com/snfx-johaver/snfx-online/issues/168)) ([08cf9ef](https://github.com/snfx-johaver/snfx-online/commit/08cf9ef848360928f7b7692557b7b52d68c083a7))

## [5.14.0](https://github.com/snfx-johaver/snfx-online/compare/v5.13.2...v5.14.0) (2026-09-14)


### Added

* **ai:** route chat through paired OpenClaw agent ([#167](https://github.com/snfx-johaver/snfx-online/issues/167)) ([7a68368](https://github.com/snfx-johaver/snfx-online/commit/7a683682fada479967263b080d46388eb994407e))

## [5.13.2](https://github.com/snfx-johaver/snfx-online/compare/v5.13.1...v5.13.2) (2026-09-14)


### Documentation

* **frost:** correct stale right-activity-rail verdict and reconcile line refs ([#166](https://github.com/snfx-johaver/snfx-online/issues/166)) ([20a9d9a](https://github.com/snfx-johaver/snfx-online/commit/20a9d9a5c0c6eaa57a371c57ae96ee17a91526e2)), closes [#147](https://github.com/snfx-johaver/snfx-online/issues/147)

## [5.13.1](https://github.com/snfx-johaver/snfx-online/compare/v5.13.0...v5.13.1) (2026-09-05)


### Fixed

* **audit:** guard npm audit success path against false or empty reports ([#162](https://github.com/snfx-johaver/snfx-online/issues/162)) ([bafe088](https://github.com/snfx-johaver/snfx-online/commit/bafe0884274a50d971ac3bebfd2decc7ef773361))

## [5.13.0](https://github.com/snfx-johaver/snfx-online/compare/v5.12.1...v5.13.0) (2026-09-05)


### Added

* **frost:** add fail-safe OpenClaw gateway and Hermes status surface ([#147](https://github.com/snfx-johaver/snfx-online/issues/147)) ([5b83d02](https://github.com/snfx-johaver/snfx-online/commit/5b83d027ca8386c638088645d2474e172d2453ef))

## [5.12.1](https://github.com/snfx-johaver/snfx-online/compare/v5.12.0...v5.12.1) (2026-09-05)


### Fixed

* **frost:** harden chat escaping and reconcile command-centre states ([#138](https://github.com/snfx-johaver/snfx-online/issues/138)) ([ef31216](https://github.com/snfx-johaver/snfx-online/commit/ef31216c6f5579d1f02e8e8e3c1a0542bab6c151))

## [5.12.0](https://github.com/snfx-johaver/snfx-online/compare/v5.11.1...v5.12.0) (2026-09-05)


### Added

* **ai:** use configured provider names ([#159](https://github.com/snfx-johaver/snfx-online/issues/159)) ([e3040af](https://github.com/snfx-johaver/snfx-online/commit/e3040afb593fbedd2adfd522980951e16a5d18b0))

## [5.11.1](https://github.com/snfx-johaver/snfx-online/compare/v5.11.0...v5.11.1) (2026-09-05)


### Fixed

* **deploy:** type-guard KEEP_BACKUPS in prune_backups ([#164](https://github.com/snfx-johaver/snfx-online/issues/164)) ([3ab555f](https://github.com/snfx-johaver/snfx-online/commit/3ab555f2e808e61eb8652e6a277eafa6bf5a32af))

## [5.11.0](https://github.com/snfx-johaver/snfx-online/compare/v5.10.4...v5.11.0) (2026-09-05)


### Added

* **ui:** live clock, site telemetry panel, and broadened tool-activity rail for Frost command centre ([#145](https://github.com/snfx-johaver/snfx-online/issues/145)) ([4859912](https://github.com/snfx-johaver/snfx-online/commit/4859912cef39d5d515c869bae4fccef5c52a4951)), closes [#155](https://github.com/snfx-johaver/snfx-online/issues/155)

## [5.10.4](https://github.com/snfx-johaver/snfx-online/compare/v5.10.3...v5.10.4) (2026-09-05)


### Fixed

* **security:** harden hotpatch extension filtering ([#157](https://github.com/snfx-johaver/snfx-online/issues/157)) ([2e1d6e5](https://github.com/snfx-johaver/snfx-online/commit/2e1d6e5e74fcb25d9b930045accf9afdacd51463))

## [5.10.3](https://github.com/snfx-johaver/snfx-online/compare/v5.10.2...v5.10.3) (2026-09-05)


### Fixed

* **voice:** prevent realtime audio stutter and echo replies ([#165](https://github.com/snfx-johaver/snfx-online/issues/165)) ([93138b6](https://github.com/snfx-johaver/snfx-online/commit/93138b6506cd7102a245c687ae5eea9d18981894))

## [5.10.2](https://github.com/snfx-johaver/snfx-online/compare/v5.10.1...v5.10.2) (2026-09-05)


### Documentation

* **deploy:** correct the front-door severity downwards ([#163](https://github.com/snfx-johaver/snfx-online/issues/163)) ([9a3c6f6](https://github.com/snfx-johaver/snfx-online/commit/9a3c6f62de64cedebd4623bd141f7e10940c2a89))

## [5.10.1](https://github.com/snfx-johaver/snfx-online/compare/v5.10.0...v5.10.1) (2026-09-05)

## [5.10.0](https://github.com/snfx-johaver/snfx-online/compare/v5.8.13...v5.10.0) (2026-09-05)


### Added

* **deploy:** assert manifest coverage and record what was hashed ([#128](https://github.com/snfx-johaver/snfx-online/issues/128)) ([2e9c85b](https://github.com/snfx-johaver/snfx-online/commit/2e9c85b396d6518d62dcf4cd1f825f9f7a2524fc))
* **seo:** add Open Graph image ([#144](https://github.com/snfx-johaver/snfx-online/issues/144)) ([b7e0018](https://github.com/snfx-johaver/snfx-online/commit/b7e00186f98e09f5ace070e266ea0d6239e7454e))
* **ui:** distinguish Frost processing states ([#155](https://github.com/snfx-johaver/snfx-online/issues/155)) ([af5712d](https://github.com/snfx-johaver/snfx-online/commit/af5712dac400cb7c4c0fde8b72dd06b0871c0833))


### Fixed

* **docker:** exclude public/uploads from build context ([#153](https://github.com/snfx-johaver/snfx-online/issues/153)) ([f82f2e2](https://github.com/snfx-johaver/snfx-online/commit/f82f2e299c15bd852a4e2aec4f808f06754ba992))
* **frost:** report 401 auth failures accurately in health probes ([#154](https://github.com/snfx-johaver/snfx-online/issues/154)) ([d8928a7](https://github.com/snfx-johaver/snfx-online/commit/d8928a7254d259f6a92f9c2e346738be48aede0e))
* **release:** align package version with newest tag ([#160](https://github.com/snfx-johaver/snfx-online/issues/160)) ([f1b106e](https://github.com/snfx-johaver/snfx-online/commit/f1b106e8bab4f56f15040919255a1fdd0ee3d25b))

## [5.8.13](https://github.com/snfx-johaver/snfx-online/compare/v5.8.12...v5.8.13) (2026-09-05)


### Fixed

* **deploy:** gate the dump prune on a verified backup, not on gzip -t ([#152](https://github.com/snfx-johaver/snfx-online/issues/152)) ([e872e8d](https://github.com/snfx-johaver/snfx-online/commit/e872e8da0627d8a22af4429b860762caafc2e387))

## [5.8.12](https://github.com/snfx-johaver/snfx-online/compare/v5.8.11...v5.8.12) (2026-09-05)


### Documentation

* **lessons:** record 192 and complete 191 with the stall case ([#151](https://github.com/snfx-johaver/snfx-online/issues/151)) ([00dacb6](https://github.com/snfx-johaver/snfx-online/commit/00dacb6c72017eefb7249f0ed28cf97c7ce576a7))

## [5.8.11](https://github.com/snfx-johaver/snfx-online/compare/v5.8.10...v5.8.11) (2026-09-05)


### Documentation

* **report:** record Lesson 191 on the shelf life of repair instructions ([#150](https://github.com/snfx-johaver/snfx-online/issues/150)) ([6fff6eb](https://github.com/snfx-johaver/snfx-online/commit/6fff6eb7538e9ccfc8743c0598ce1b5cb9138947)), closes [#136](https://github.com/snfx-johaver/snfx-online/issues/136)

## [5.8.10](https://github.com/snfx-johaver/snfx-online/compare/v5.8.9...v5.8.10) (2026-09-05)


### Documentation

* **report:** record Lesson 190 on failure messages as executing prose ([#149](https://github.com/snfx-johaver/snfx-online/issues/149)) ([9daff79](https://github.com/snfx-johaver/snfx-online/commit/9daff798993c8facc6f83e53746e43db2f43af4e)), closes [#136](https://github.com/snfx-johaver/snfx-online/issues/136)

## [5.8.9](https://github.com/snfx-johaver/snfx-online/compare/v5.8.8...v5.8.9) (2026-09-04)


### Fixed

* **test:** correct the false revert mechanism in the version guard's diagnosis ([#148](https://github.com/snfx-johaver/snfx-online/issues/148)) ([8061298](https://github.com/snfx-johaver/snfx-online/commit/80612983aa90bbffd7cef345c4e6c336ceb1db3e)), closes [#136](https://github.com/snfx-johaver/snfx-online/issues/136) [#136](https://github.com/snfx-johaver/snfx-online/issues/136) [#136](https://github.com/snfx-johaver/snfx-online/issues/136) [#142](https://github.com/snfx-johaver/snfx-online/issues/142) [#136](https://github.com/snfx-johaver/snfx-online/issues/136) [#136](https://github.com/snfx-johaver/snfx-online/issues/136)

## [5.8.8](https://github.com/snfx-johaver/snfx-online/compare/v5.8.7...v5.8.8) (2026-09-04)


### Documentation

* **report:** correct Lesson 186's mechanism and record Lesson 189 ([#146](https://github.com/snfx-johaver/snfx-online/issues/146)) ([f2639a1](https://github.com/snfx-johaver/snfx-online/commit/f2639a184e5726b6376baba9a20a73c70bfa9e33)), closes [#136](https://github.com/snfx-johaver/snfx-online/issues/136) [#136](https://github.com/snfx-johaver/snfx-online/issues/136) [#142](https://github.com/snfx-johaver/snfx-online/issues/142) [#136](https://github.com/snfx-johaver/snfx-online/issues/136)

## [5.8.7](https://github.com/snfx-johaver/snfx-online/compare/v5.8.6...v5.8.7) (2026-09-04)

## [5.8.6](https://github.com/snfx-johaver/snfx-online/compare/v5.8.5...v5.8.6) (2026-09-04)


### Documentation

* **report:** record Lesson 188 -- a control planted in the matched form ([#143](https://github.com/snfx-johaver/snfx-online/issues/143)) ([ad91db1](https://github.com/snfx-johaver/snfx-online/commit/ad91db108158c18500dfc2db331b6e56f8956397))

## [5.8.5](https://github.com/snfx-johaver/snfx-online/compare/v5.8.4...v5.8.5) (2026-09-04)


### Fixed

* **release:** restore the version reverted by [#136](https://github.com/snfx-johaver/snfx-online/issues/136) and unbreak tagging ([#141](https://github.com/snfx-johaver/snfx-online/issues/141)) ([398c283](https://github.com/snfx-johaver/snfx-online/commit/398c28302ca6c22146ec778ef0041252254c0f0a)), closes [#140](https://github.com/snfx-johaver/snfx-online/issues/140) [#140](https://github.com/snfx-johaver/snfx-online/issues/140)

## [5.8.4](https://github.com/snfx-johaver/snfx-online/compare/v5.8.3...v5.8.4) (2026-09-04)


### Documentation

* **report:** record Lesson 184 -- recorded knowledge that did not reach the moment of use ([#137](https://github.com/snfx-johaver/snfx-online/issues/137)) ([22c1584](https://github.com/snfx-johaver/snfx-online/commit/22c158492edfb9704003f7e7063e9c0d0f200f4f)), closes [#133](https://github.com/snfx-johaver/snfx-online/issues/133) [#133](https://github.com/snfx-johaver/snfx-online/issues/133) [#134](https://github.com/snfx-johaver/snfx-online/issues/134) [#135](https://github.com/snfx-johaver/snfx-online/issues/135)

## [5.8.3](https://github.com/snfx-johaver/snfx-online/compare/v5.8.2...v5.8.3) (2026-09-04)


### Documentation

* **report:** record Lesson 183 -- read the decider, not the outcome ([#135](https://github.com/snfx-johaver/snfx-online/issues/135)) ([56d4a72](https://github.com/snfx-johaver/snfx-online/commit/56d4a7223b6481ad06b53e4623b9364a402981ad)), closes [#133](https://github.com/snfx-johaver/snfx-online/issues/133)

## [5.8.2](https://github.com/snfx-johaver/snfx-online/compare/v5.8.1...v5.8.2) (2026-09-04)


### Documentation

* **report:** record Lesson 182 -- corrections repeat the error they fix ([#134](https://github.com/snfx-johaver/snfx-online/issues/134)) ([835c8ce](https://github.com/snfx-johaver/snfx-online/commit/835c8ceaccf44388bde101fa5ddbd584c8aa915f))

## [5.8.1](https://github.com/snfx-johaver/snfx-online/compare/v5.8.0...v5.8.1) (2026-09-04)


### Documentation

* **deploy:** correct the byte-vs-character premise behind the no-digest rule ([#133](https://github.com/snfx-johaver/snfx-online/issues/133)) ([1d610f8](https://github.com/snfx-johaver/snfx-online/commit/1d610f8ebea1e27dff97df20ef504c92fc3a972c))

## [5.8.0](https://github.com/snfx-johaver/snfx-online/compare/v5.7.15...v5.8.0) (2026-09-04)


### Added

* **deploy:** record base-image identity in the manifest ([#132](https://github.com/snfx-johaver/snfx-online/issues/132)) ([508e01a](https://github.com/snfx-johaver/snfx-online/commit/508e01aca05bd008e8f0030e820d7abda71fafa8))

## [5.7.15](https://github.com/snfx-johaver/snfx-online/compare/v5.7.14...v5.7.15) (2026-09-04)


### Fixed

* **voice:** audio scheduling lead, underrun counting, and barge-in stop ([#130](https://github.com/snfx-johaver/snfx-online/issues/130)) ([de1a6a3](https://github.com/snfx-johaver/snfx-online/commit/de1a6a322f2d84cc5fd59fa0254182d121ec0e1a))

## [5.7.14](https://github.com/snfx-johaver/snfx-online/compare/v5.7.13...v5.7.14) (2026-09-04)


### Fixed

* **uploads:** refuse the write when the mount is absent instead of losing it ([#124](https://github.com/snfx-johaver/snfx-online/issues/124)) ([a5b1226](https://github.com/snfx-johaver/snfx-online/commit/a5b122609d7b8405e21e3e2bff213350693bfcc7)), closes [#121](https://github.com/snfx-johaver/snfx-online/issues/121)

## [5.7.13](https://github.com/snfx-johaver/snfx-online/compare/v5.7.12...v5.7.13) (2026-09-04)


### Fixed

* **deploy:** single-source the backup glob, add a production oracle ([#131](https://github.com/snfx-johaver/snfx-online/issues/131)) ([f11b110](https://github.com/snfx-johaver/snfx-online/commit/f11b1104cfffcf3d489dcd68a5617a33f15672f9))

## [5.7.12](https://github.com/snfx-johaver/snfx-online/compare/v5.7.11...v5.7.12) (2026-09-04)

## [5.7.11](https://github.com/snfx-johaver/snfx-online/compare/v5.7.10...v5.7.11) (2026-09-04)


### Fixed

* **deploy:** measure symlinks in the deploy manifest, and refuse duplicate rows ([#127](https://github.com/snfx-johaver/snfx-online/issues/127)) ([64c277e](https://github.com/snfx-johaver/snfx-online/commit/64c277e7ad3d45fdc0aebd1b2321deb30d10ded1))

## [5.7.10](https://github.com/snfx-johaver/snfx-online/compare/v5.7.9...v5.7.10) (2026-09-04)

## [5.7.9](https://github.com/snfx-johaver/snfx-online/compare/v5.7.8...v5.7.9) (2026-09-04)

## [5.7.8](https://github.com/snfx-johaver/snfx-online/compare/v5.7.7...v5.7.8) (2026-09-04)


### Documentation

* **release:** record lessons 174 and 175, and correct 174 derivation ([98038b1](https://github.com/snfx-johaver/snfx-online/commit/98038b1c9241b570dcb2a582191c5e1282ec5800))

## [5.7.7](https://github.com/snfx-johaver/snfx-online/compare/v5.7.6...v5.7.7) (2026-09-04)


### Fixed

* **deploy:** close three gaps where a gate ran, reported, and measured nothing ([#121](https://github.com/snfx-johaver/snfx-online/issues/121)) ([cc8999b](https://github.com/snfx-johaver/snfx-online/commit/cc8999b481fc2dd60b41e1b3a16b3f41d4fe33c3))

## [5.7.6](https://github.com/snfx-johaver/snfx-online/compare/v5.7.5...v5.7.6) (2026-09-04)

## [5.7.5](https://github.com/snfx-johaver/snfx-online/compare/v5.7.4...v5.7.5) (2026-09-04)


### Fixed

* **server:** return a real 404 for unmatched paths instead of the homepage ([#118](https://github.com/snfx-johaver/snfx-online/issues/118)) ([ab7cdd8](https://github.com/snfx-johaver/snfx-online/commit/ab7cdd839e57efba5689c0e016bbe079294cae15))

## [5.7.4](https://github.com/snfx-johaver/snfx-online/compare/v5.7.3...v5.7.4) (2026-09-04)


### Fixed

* **deploy:** bound the magnitude of the keep count, not just its digits ([#116](https://github.com/snfx-johaver/snfx-online/issues/116)) ([4667103](https://github.com/snfx-johaver/snfx-online/commit/4667103c3b0fad2bf6899c9d5d91fb039e6468ae))

## [5.7.3](https://github.com/snfx-johaver/snfx-online/compare/v5.7.2...v5.7.3) (2026-09-04)


### Performance

* **homepage:** cut the Google Fonts request from 29 families to 4 ([#117](https://github.com/snfx-johaver/snfx-online/issues/117)) ([c7deab2](https://github.com/snfx-johaver/snfx-online/commit/c7deab2efd4d8c93dcc7bc83e91f4ab121d433b8))

## [5.7.2](https://github.com/snfx-johaver/snfx-online/compare/v5.7.1...v5.7.2) (2026-09-04)


### Fixed

* **deploy:** make one reading of the keep count, and one derivation for the control to pin ([#115](https://github.com/snfx-johaver/snfx-online/issues/115)) ([ec9bdee](https://github.com/snfx-johaver/snfx-online/commit/ec9bdee355300d09b3c34d2660d2ac272c0bd151)), closes [#114](https://github.com/snfx-johaver/snfx-online/issues/114)

## [5.7.1](https://github.com/snfx-johaver/snfx-online/compare/v5.7.0...v5.7.1) (2026-09-04)


### Fixed

* work through Joris's ranked list -- backup retention, image bloat, and two gates that passed on nothing ([#114](https://github.com/snfx-johaver/snfx-online/issues/114)) ([b6bde42](https://github.com/snfx-johaver/snfx-online/commit/b6bde429df618bffbb6e589143d9d539ee08e619))

## [5.7.0](https://github.com/snfx-johaver/snfx-online/compare/v5.6.1...v5.7.0) (2026-09-04)


### Added

* **deploy:** measure the front door, not just the container ([#113](https://github.com/snfx-johaver/snfx-online/issues/113)) ([3f0fbec](https://github.com/snfx-johaver/snfx-online/commit/3f0fbec29560e625d07a0be1a91987454103bd96))

## [5.6.1](https://github.com/snfx-johaver/snfx-online/compare/v5.6.0...v5.6.1) (2026-09-04)


### Fixed

* **drift:** check the exclusion declaration instead of believing it ([#112](https://github.com/snfx-johaver/snfx-online/issues/112)) ([bbc2a67](https://github.com/snfx-johaver/snfx-online/commit/bbc2a67bcc88103d5f5e7977d672cfd285a55993)), closes [#111](https://github.com/snfx-johaver/snfx-online/issues/111)

## [5.6.0](https://github.com/snfx-johaver/snfx-online/compare/v5.5.11...v5.6.0) (2026-09-04)


### Added

* **deploy:** make the manifest declare what it did not measure ([#111](https://github.com/snfx-johaver/snfx-online/issues/111)) ([292fc08](https://github.com/snfx-johaver/snfx-online/commit/292fc08ce593625cec76c76f87bdca7b4fee27e5))

## [5.5.11](https://github.com/snfx-johaver/snfx-online/compare/v5.5.10...v5.5.11) (2026-09-04)


### Fixed

* **drift:** derive the manifest predicate from the ref, not from disk ([#110](https://github.com/snfx-johaver/snfx-online/issues/110)) ([9ee95af](https://github.com/snfx-johaver/snfx-online/commit/9ee95afec0d1f4ecff6f66a4ab53abee758a256a))

## [5.5.10](https://github.com/snfx-johaver/snfx-online/compare/v5.5.9...v5.5.10) (2026-09-04)

## [5.5.9](https://github.com/snfx-johaver/snfx-online/compare/v5.5.8...v5.5.9) (2026-09-04)


### Fixed

* **drift:** make --manifest reject four ways of measuring nothing ([#108](https://github.com/snfx-johaver/snfx-online/issues/108)) ([668a067](https://github.com/snfx-johaver/snfx-online/commit/668a067e1985adb709e9244616f58ed6b2416b65))

## [5.5.8](https://github.com/snfx-johaver/snfx-online/compare/v5.5.7...v5.5.8) (2026-09-04)


### Fixed

* **drift:** stop the lost-sync guard answering for other guards ([#107](https://github.com/snfx-johaver/snfx-online/issues/107)) ([5d5ab33](https://github.com/snfx-johaver/snfx-online/commit/5d5ab33a79b15630e03bf3634c21bc1abbeed12b))

## [5.5.7](https://github.com/snfx-johaver/snfx-online/compare/v5.5.6...v5.5.7) (2026-09-04)


### Fixed

* **drift:** classify by behaviour, not by name, in three more places ([#106](https://github.com/snfx-johaver/snfx-online/issues/106)) ([06cd5a1](https://github.com/snfx-johaver/snfx-online/commit/06cd5a158a626b2ba503bbf322a5983ae9d85dd9)), closes [#105](https://github.com/snfx-johaver/snfx-online/issues/105) [#105](https://github.com/snfx-johaver/snfx-online/issues/105) [#104](https://github.com/snfx-johaver/snfx-online/issues/104) [#105](https://github.com/snfx-johaver/snfx-online/issues/105)

## [5.5.6](https://github.com/snfx-johaver/snfx-online/compare/v5.5.5...v5.5.6) (2026-09-04)


### Fixed

* derive the deploy rule's runtime set from the Dockerfile ([#105](https://github.com/snfx-johaver/snfx-online/issues/105)) ([33ea822](https://github.com/snfx-johaver/snfx-online/commit/33ea82278183f1693aec96a633fc6199ab05d851))

## [5.5.5](https://github.com/snfx-johaver/snfx-online/compare/v5.5.4...v5.5.5) (2026-09-04)


### Fixed

* make the deploy-drift rule executable and close the lockfile hole ([#104](https://github.com/snfx-johaver/snfx-online/issues/104)) ([522470e](https://github.com/snfx-johaver/snfx-online/commit/522470e029d04166683c2c6efb6801032bf61afb))

## [5.5.4](https://github.com/snfx-johaver/snfx-online/compare/v5.5.3...v5.5.4) (2026-09-04)


### Documentation

* record why 5.5.3 is not deployed, and the rule that decides it ([#103](https://github.com/snfx-johaver/snfx-online/issues/103)) ([e9576b1](https://github.com/snfx-johaver/snfx-online/commit/e9576b128d35df315d644d6935500fdf7237b3e1))

## [5.5.3](https://github.com/snfx-johaver/snfx-online/compare/v5.5.2...v5.5.3) (2026-09-04)


### Documentation

* record the 5.5.2 deploy, lessons 112-118, and pin the payload carriers in tests ([#102](https://github.com/snfx-johaver/snfx-online/issues/102)) ([07b6449](https://github.com/snfx-johaver/snfx-online/commit/07b6449bded01dfee47f16bf5596ae89ace3f8a1)), closes [#100](https://github.com/snfx-johaver/snfx-online/issues/100) [#101](https://github.com/snfx-johaver/snfx-online/issues/101) [#100](https://github.com/snfx-johaver/snfx-online/issues/100)

## [5.5.2](https://github.com/snfx-johaver/snfx-online/compare/v5.5.1...v5.5.2) (2026-09-04)


### Fixed

* **voice:** persist the turn corpus so a container rebuild cannot destroy it ([#101](https://github.com/snfx-johaver/snfx-online/issues/101)) ([c59af27](https://github.com/snfx-johaver/snfx-online/commit/c59af27722383c8a5073d05902763c26eb2dcb25))

## [5.5.1](https://github.com/snfx-johaver/snfx-online/compare/v5.5.0...v5.5.1) (2026-09-04)


### Fixed

* **security:** guard every unauthenticated API response, not one route ([#100](https://github.com/snfx-johaver/snfx-online/issues/100)) ([1aedfa5](https://github.com/snfx-johaver/snfx-online/commit/1aedfa52997d9e07839a001ff470422c957670e7))

## [5.5.0](https://github.com/snfx-johaver/snfx-online/compare/v5.4.24...v5.5.0) (2026-09-03)


### Added

* **frost:** surface staleness, route state to the orb, guard the public payload ([1255ce8](https://github.com/snfx-johaver/snfx-online/commit/1255ce80ac30dfa3562b334514746fea7a32dc57))

## [5.4.24](https://github.com/snfx-johaver/snfx-online/compare/v5.4.23...v5.4.24) (2026-09-03)


### Fixed

* **voice:** lower speech gate below the ceiling of its own input ([#98](https://github.com/snfx-johaver/snfx-online/issues/98)) ([e6f9dae](https://github.com/snfx-johaver/snfx-online/commit/e6f9dae4b02760627a0922d8ca99c671f57a2739))

## [5.4.23](https://github.com/snfx-johaver/snfx-online/compare/v5.4.22...v5.4.23) (2026-09-03)


### Fixed

* **voice:** name the caller of a shared route, so `client: null` reads ([#97](https://github.com/snfx-johaver/snfx-online/issues/97)) ([3709575](https://github.com/snfx-johaver/snfx-online/commit/370957558280f9a46aed4867e8602868e333902b))

## [5.4.22](https://github.com/snfx-johaver/snfx-online/compare/v5.4.21...v5.4.22) (2026-09-03)


### Fixed

* **voice:** a measured zero is not an absence in the acoustics record ([#96](https://github.com/snfx-johaver/snfx-online/issues/96)) ([186bb0a](https://github.com/snfx-johaver/snfx-online/commit/186bb0aacef5f334e9faa697906793215955ff15))

## [5.4.21](https://github.com/snfx-johaver/snfx-online/compare/v5.4.20...v5.4.21) (2026-09-03)


### Fixed

* **deploy:** read the flag from the endpoint the surface consults ([#95](https://github.com/snfx-johaver/snfx-online/issues/95)) ([4eab7b0](https://github.com/snfx-johaver/snfx-online/commit/4eab7b0a3d96e204e67f9760e1a4c1f274d4d81e))

## [5.4.20](https://github.com/snfx-johaver/snfx-online/compare/v5.4.19...v5.4.20) (2026-09-03)


### Documentation

* correct the flag-off claim and record lessons 77-78 ([#94](https://github.com/snfx-johaver/snfx-online/issues/94)) ([f4a0927](https://github.com/snfx-johaver/snfx-online/commit/f4a09274f507f5f51bc35bc7816c84329018ca88))

## [5.4.19](https://github.com/snfx-johaver/snfx-online/compare/v5.4.18...v5.4.19) (2026-09-03)


### Fixed

* **deploy:** report the command centre's effective state, not one of its inputs ([#93](https://github.com/snfx-johaver/snfx-online/issues/93)) ([681ac3d](https://github.com/snfx-johaver/snfx-online/commit/681ac3d41ce6e509b5ead7f7b164c542f5607580))

## [5.4.18](https://github.com/snfx-johaver/snfx-online/compare/v5.4.17...v5.4.18) (2026-09-03)


### Fixed

* **frost:** let the wake-word verdict outlive the detector that produced it ([#92](https://github.com/snfx-johaver/snfx-online/issues/92)) ([812b2ae](https://github.com/snfx-johaver/snfx-online/commit/812b2aef6f87c99317acc7c725a783e4f6a4d84b))

## [5.4.17](https://github.com/snfx-johaver/snfx-online/compare/v5.4.16...v5.4.17) (2026-09-03)

## [5.4.16](https://github.com/snfx-johaver/snfx-online/compare/v5.4.15...v5.4.16) (2026-09-03)


### Fixed

* **frost:** guard the detector reference the `needs https` fix reads through ([#90](https://github.com/snfx-johaver/snfx-online/issues/90)) ([2997413](https://github.com/snfx-johaver/snfx-online/commit/29974139eff975d76db25cd8ba0158c387b95180))

## [5.4.15](https://github.com/snfx-johaver/snfx-online/compare/v5.4.14...v5.4.15) (2026-09-03)


### Documentation

* **release:** record the 5.4.14 deploy and two probe defects ([#89](https://github.com/snfx-johaver/snfx-online/issues/89)) ([95b23f0](https://github.com/snfx-johaver/snfx-online/commit/95b23f0a246d00dc045a08c72999d9e228a6ea4a))

## [5.4.14](https://github.com/snfx-johaver/snfx-online/compare/v5.4.13...v5.4.14) (2026-09-03)


### Fixed

* **frost:** make `needs https` reachable and paint the muted wake meter ([#88](https://github.com/snfx-johaver/snfx-online/issues/88)) ([32b2f35](https://github.com/snfx-johaver/snfx-online/commit/32b2f352a2f6494c5fa5fad9a1c6215666290aa3))

## [5.4.13](https://github.com/snfx-johaver/snfx-online/compare/v5.4.12...v5.4.13) (2026-09-03)


### Fixed

* **deploy:** repair the uploads bind-mount permission instead of warning about it ([#87](https://github.com/snfx-johaver/snfx-online/issues/87)) ([b3fa500](https://github.com/snfx-johaver/snfx-online/commit/b3fa50037001d35020a106624eb0d3dd412a7284)), closes [#86](https://github.com/snfx-johaver/snfx-online/issues/86)

## [5.4.12](https://github.com/snfx-johaver/snfx-online/compare/v5.4.11...v5.4.12) (2026-09-03)


### Fixed

* a dead wake word must not look like a healthy one ([#86](https://github.com/snfx-johaver/snfx-online/issues/86)) ([f6b395d](https://github.com/snfx-johaver/snfx-online/commit/f6b395d3e1e9446a34d8d1fe166827f1c64816d0))

## [5.4.11](https://github.com/snfx-johaver/snfx-online/compare/v5.4.10...v5.4.11) (2026-09-03)


### Fixed

* a backend timeout is not a broken microphone, and not the user's doing ([#85](https://github.com/snfx-johaver/snfx-online/issues/85)) ([78a10e2](https://github.com/snfx-johaver/snfx-online/commit/78a10e2c2b36761ad1111e054fca59854af0e4bb))

## [5.4.10](https://github.com/snfx-johaver/snfx-online/compare/v5.4.9...v5.4.10) (2026-09-03)


### Documentation

* record the 5.4.9 deploy and lesson 62 ([#84](https://github.com/snfx-johaver/snfx-online/issues/84)) ([b97b21b](https://github.com/snfx-johaver/snfx-online/commit/b97b21b3b82efc090358101f70de1f8e4f7f4cdc)), closes [#82](https://github.com/snfx-johaver/snfx-online/issues/82) [#83](https://github.com/snfx-johaver/snfx-online/issues/83)

## [5.4.9](https://github.com/snfx-johaver/snfx-online/compare/v5.4.8...v5.4.9) (2026-09-03)


### Fixed

* **voice:** a failed worklet script must not report the microphone as broken ([#83](https://github.com/snfx-johaver/snfx-online/issues/83)) ([34e4241](https://github.com/snfx-johaver/snfx-online/commit/34e424135ff8afd0e80514b5688e92bc53f41b5e))

## [5.4.8](https://github.com/snfx-johaver/snfx-online/compare/v5.4.7...v5.4.8) (2026-09-03)

## [5.4.7](https://github.com/snfx-johaver/snfx-online/compare/v5.4.6...v5.4.7) (2026-09-03)

## [5.4.6](https://github.com/snfx-johaver/snfx-online/compare/v5.4.5...v5.4.6) (2026-09-03)


### Fixed

* **voice:** split the mic classifier so a failed model download is not a mic verdict ([#80](https://github.com/snfx-johaver/snfx-online/issues/80)) ([e64510e](https://github.com/snfx-johaver/snfx-online/commit/e64510e271d12549ef07c2c0776c7427cd7ce800))

## [5.4.5](https://github.com/snfx-johaver/snfx-online/compare/v5.4.4...v5.4.5) (2026-09-03)

## [5.4.4](https://github.com/snfx-johaver/snfx-online/compare/v5.4.3...v5.4.4) (2026-09-03)


### Fixed

* **frost:** resolve the state machine per call and narrow the report guard ([#78](https://github.com/snfx-johaver/snfx-online/issues/78)) ([4d93903](https://github.com/snfx-johaver/snfx-online/commit/4d9390361a59a918276e85708e49e8bf973a0b34))

## [5.4.3](https://github.com/snfx-johaver/snfx-online/compare/v5.4.2...v5.4.3) (2026-09-03)


### Fixed

* **frost:** give the status label an owner so an error survives the state write ([#77](https://github.com/snfx-johaver/snfx-online/issues/77)) ([832c8bd](https://github.com/snfx-johaver/snfx-online/commit/832c8bd99ab9d855f6682aa9388018de50c0471b))

## [5.4.2](https://github.com/snfx-johaver/snfx-online/compare/v5.4.1...v5.4.2) (2026-09-03)


### Fixed

* **frost:** make transcribing reachable, and stop the mic meter reporting idle when it is denied ([#76](https://github.com/snfx-johaver/snfx-online/issues/76)) ([d62e5fa](https://github.com/snfx-johaver/snfx-online/commit/d62e5faa7f7e621e037546d64abe564ee75e2ea7))

## [5.4.1](https://github.com/snfx-johaver/snfx-online/compare/v5.4.0...v5.4.1) (2026-09-03)


### Fixed

* **voice:** release the microphone when the command centre closes ([#75](https://github.com/snfx-johaver/snfx-online/issues/75)) ([165efca](https://github.com/snfx-johaver/snfx-online/commit/165efca1ac34383920d53231733f0c039a1f88f7))

## [5.4.0](https://github.com/snfx-johaver/snfx-online/compare/v5.3.1...v5.4.0) (2026-09-03)


### Added

* **voice:** every turn leaves a sanitised acoustic record, and nothing gates on it ([#74](https://github.com/snfx-johaver/snfx-online/issues/74)) ([3839efc](https://github.com/snfx-johaver/snfx-online/commit/3839efcef73baa9f1677b89cfc5e2a40ed0670ad))

## [5.3.1](https://github.com/snfx-johaver/snfx-online/compare/v5.3.0...v5.3.1) (2026-09-03)


### Fixed

* **voice:** every recording path opens the microphone the same way, with AGC off ([#73](https://github.com/snfx-johaver/snfx-online/issues/73)) ([a608b89](https://github.com/snfx-johaver/snfx-online/commit/a608b899c4ed03e17f98bf75cb1094c354e2b9d9))

## [5.3.0](https://github.com/snfx-johaver/snfx-online/compare/v5.2.2...v5.3.0) (2026-09-03)


### Added

* **voice:** measure how far away a speaker was, and report it without gating ([#72](https://github.com/snfx-johaver/snfx-online/issues/72)) ([4377f9e](https://github.com/snfx-johaver/snfx-online/commit/4377f9e69905f420dc4ebf14368d025c2acdc21f))

## [5.2.2](https://github.com/snfx-johaver/snfx-online/compare/v5.2.1...v5.2.2) (2026-09-03)

## [5.2.1](https://github.com/snfx-johaver/snfx-online/compare/v5.2.0...v5.2.1) (2026-09-03)


### Fixed

* **voice:** the silence gate did not fire on real silence -- corrected by measurement ([#70](https://github.com/snfx-johaver/snfx-online/issues/70)) ([693ea77](https://github.com/snfx-johaver/snfx-online/commit/693ea77688de2f9f35b1e40fb4e7a5f2ecc0fcf0))

## [5.2.0](https://github.com/snfx-johaver/snfx-online/compare/v5.1.4...v5.2.0) (2026-09-03)


### Added

* **frost:** fill the rail from real tool calls, and stop the orb faking a level ([5f2c241](https://github.com/snfx-johaver/snfx-online/commit/5f2c2413695ca62d43a5f9662ba8d2ddc8c9a67c))


### Fixed

* **voice:** stop silence becoming a user turn, and bound the open microphone ([99d6a84](https://github.com/snfx-johaver/snfx-online/commit/99d6a84ce868f0d98046e95ef539b3be3d323c78))

## [5.1.4](https://github.com/snfx-johaver/snfx-online/compare/v5.1.3...v5.1.4) (2026-09-03)


### Fixed

* **frost:** report a refusal as a refusal, not as an outage ([2f97d41](https://github.com/snfx-johaver/snfx-online/commit/2f97d41e527a6a6896836ab32ae6fd9d7e450e5a))

## [5.1.3](https://github.com/snfx-johaver/snfx-online/compare/v5.1.2...v5.1.3) (2026-09-03)


### Fixed

* **frost:** escape search results, and test the property not the sites ([98ed32c](https://github.com/snfx-johaver/snfx-online/commit/98ed32cff50ae10a0dd6f2982a3e75051343b040))

## [5.1.2](https://github.com/snfx-johaver/snfx-online/compare/v5.1.1...v5.1.2) (2026-09-03)


### Fixed

* **frost:** escape chat markdown and allow-list link schemes ([3c79365](https://github.com/snfx-johaver/snfx-online/commit/3c793654b308a2734973e9b310d30209648cc036))

## [5.1.1](https://github.com/snfx-johaver/snfx-online/compare/v5.1.0...v5.1.1) (2026-09-03)


### Fixed

* **frost:** remove a fourth health claim, and bind the check to the claim ([7f051fb](https://github.com/snfx-johaver/snfx-online/commit/7f051fb0d12b65320c12072f54f968dc38e8cf64))

## [5.1.0](https://github.com/snfx-johaver/snfx-online/compare/v5.0.9...v5.1.0) (2026-09-03)


### Added

* **frost:** make command-center mode reachable and host the real chat inside it ([ef89a88](https://github.com/snfx-johaver/snfx-online/commit/ef89a8864c573a7f0e3d8df37b8aaeff0d704e78))

## [5.0.9](https://github.com/snfx-johaver/snfx-online/compare/v5.0.8...v5.0.9) (2026-09-03)


### Fixed

* **deploy:** back up the database, and audit the line-ending policy ([403c940](https://github.com/snfx-johaver/snfx-online/commit/403c9405f1155fd55530599a13be635498ec083d))

## [5.0.8](https://github.com/snfx-johaver/snfx-online/compare/v5.0.7...v5.0.8) (2026-09-03)


### Documentation

* **release:** record the owner's ruling and three ways to misread this host ([df8585e](https://github.com/snfx-johaver/snfx-online/commit/df8585e233099eae25b1d778de55e1339f78d5ef))

## [5.0.7](https://github.com/snfx-johaver/snfx-online/compare/v5.0.6...v5.0.7) (2026-09-03)


### Documentation

* **release:** record the docs-only deploy question as the owner's to settle ([ccc6530](https://github.com/snfx-johaver/snfx-online/commit/ccc6530948b9268c6413899f732ff5543ed6707d))

## [5.0.6](https://github.com/snfx-johaver/snfx-online/compare/v5.0.5...v5.0.6) (2026-09-03)


### Documentation

* **release:** record why the same zero meant two different things ([aea3fe6](https://github.com/snfx-johaver/snfx-online/commit/aea3fe628355696a9125cc591b5e951bb836d480))

## [5.0.5](https://github.com/snfx-johaver/snfx-online/compare/v5.0.4...v5.0.5) (2026-09-03)


### Documentation

* **release:** record the scope defect and its production verification ([4461c92](https://github.com/snfx-johaver/snfx-online/commit/4461c922e9044a9e78afa250d10e45a7175fcaa9))

## [5.0.4](https://github.com/snfx-johaver/snfx-online/compare/v5.0.3...v5.0.4) (2026-09-03)


### Fixed

* **frost:** three classic scripts never ran in the browser ([283585d](https://github.com/snfx-johaver/snfx-online/commit/283585dd3499dcba12efd3d7416c5908a4ada57b))

## [5.0.3](https://github.com/snfx-johaver/snfx-online/compare/v5.0.2...v5.0.3) (2026-09-03)


### Documentation

* **release:** the 5.0 final report, and what it could not establish ([87cab3a](https://github.com/snfx-johaver/snfx-online/commit/87cab3af3cf31d540754208c665ac3297bb5d030))

## [5.0.2](https://github.com/snfx-johaver/snfx-online/compare/v5.0.1...v5.0.2) (2026-09-03)

## [5.0.1](https://github.com/snfx-johaver/snfx-online/compare/v5.0.0...v5.0.1) (2026-09-03)


### Fixed

* **deploy:** stop the deploy script orphaning its own rollback image ([0485b47](https://github.com/snfx-johaver/snfx-online/commit/0485b47eab4da1eac7b3b95869c691b42356edee))

## [5.0.0](https://github.com/snfx-johaver/snfx-online/compare/v4.24.3...v5.0.0) (2026-09-03)


### Added

* **frost:** add the 5.0 feature flag, state machine and version endpoint ([b4d139b](https://github.com/snfx-johaver/snfx-online/commit/b4d139b8b9505b5bb532df570be1e3017c253762))
* **frost:** the three modes, derived rather than assigned ([f74419c](https://github.com/snfx-johaver/snfx-online/commit/f74419cee4db2e03384995574904ac1122ecaca4))


### Fixed

* **frost:** one microphone instead of four ([22524ea](https://github.com/snfx-johaver/snfx-online/commit/22524eacd96e85a4cc8c9323f9daaa1495e54a4d))
* **release:** roll back to the baseline production is actually on ([bad1109](https://github.com/snfx-johaver/snfx-online/commit/bad1109920a6baa41da6f8aa5ee7cb161036adb6))
* **scene:** gate the loader on the fox actually loading ([d23c208](https://github.com/snfx-johaver/snfx-online/commit/d23c20840c7d94cb0f19659ed6048a94fbbb99cb))
* **wakeword:** commit the models the detector actually loads ([16cea2a](https://github.com/snfx-johaver/snfx-online/commit/16cea2a9659f56308143f384c22372666d111f29))
* **wakeword:** make the training pipeline measure something real ([f2bf5e3](https://github.com/snfx-johaver/snfx-online/commit/f2bf5e3509366d3ca34cf56cb571b79464983793))


### Performance

* **frost:** speak the answer while it is still being generated ([4dc05b7](https://github.com/snfx-johaver/snfx-online/commit/4dc05b73e0ee7aac982c8ea44d0d509c2d13764e))
* **frost:** stop generating ~1.9s of unheard reasoning per voice turn ([285cbb0](https://github.com/snfx-johaver/snfx-online/commit/285cbb0e97db3d5703d179d3d226563372ef730d))
* **frost:** stop waiting two seconds after every sentence ([3149e78](https://github.com/snfx-johaver/snfx-online/commit/3149e781bfcab9c99b3e0520012a22cb31285c79))


### Documentation

* **frost:** bring the plan up to date with what was actually built ([5792c53](https://github.com/snfx-johaver/snfx-online/commit/5792c5344efae57e759dcc075d01631e7de74656))
* **frost:** document the command centre, the release and both rollbacks ([04f327d](https://github.com/snfx-johaver/snfx-online/commit/04f327da0c8a894089a8fb9e8535d52e8d09cbad))


### Maintenance

* **release:** deploy and rollback scripts, and an LF policy ([21e3f28](https://github.com/snfx-johaver/snfx-online/commit/21e3f2891855e59bd29cf3c3b0f3894fb00a12bc))

## [4.24.3](https://github.com/snfx-johaver/snfx-online/compare/v4.24.2...v4.24.3) (2026-09-03)


### Documentation

* **blog:** correct stale storage claims and record the /api/posts shape ([#67](https://github.com/snfx-johaver/snfx-online/issues/67)) ([78ed60b](https://github.com/snfx-johaver/snfx-online/commit/78ed60bff6f5dfa257dc00b42a015322190de3d5))

## [4.24.2](https://github.com/snfx-johaver/snfx-online/compare/v4.24.1...v4.24.2) (2026-09-03)


### Documentation

* **deploy:** record the NAS release procedure in readme.txt ([#66](https://github.com/snfx-johaver/snfx-online/issues/66)) ([d3517e9](https://github.com/snfx-johaver/snfx-online/commit/d3517e907bc5c55332881dbea8415587de17a3f0))

## [4.24.1](https://github.com/snfx-johaver/snfx-online/compare/v4.24.0...v4.24.1) (2026-09-02)


### Documentation

* **deploy:** record the uploads mount's host-ownership requirement ([#65](https://github.com/snfx-johaver/snfx-online/issues/65)) ([59e5c56](https://github.com/snfx-johaver/snfx-online/commit/59e5c5652c5712a401302d89f7c106e0b7fcacde))

## [4.24.0](https://github.com/snfx-johaver/snfx-online/compare/v4.23.0...v4.24.0) (2026-09-02)


### Added

* **blog:** add an inline image gallery to the post reader ([#64](https://github.com/snfx-johaver/snfx-online/issues/64)) ([47b5d1a](https://github.com/snfx-johaver/snfx-online/commit/47b5d1a312b53b09685b2d78f6b3bfa6c4b119ee))

## [4.23.0](https://github.com/snfx-johaver/snfx-online/compare/v4.22.4...v4.23.0) (2026-09-02)


### Added

* **blog:** share title and LinkedIn URL between both blog write paths ([#63](https://github.com/snfx-johaver/snfx-online/issues/63)) ([56de19d](https://github.com/snfx-johaver/snfx-online/commit/56de19daf2acc91ed45f1c0fb02e7af70c11d020)), closes [#9](https://github.com/snfx-johaver/snfx-online/issues/9)

## [4.22.4](https://github.com/snfx-johaver/snfx-online/compare/v4.22.3...v4.22.4) (2026-09-02)


### Fixed

* **security:** stop reporting healthy hairpin traffic as degraded client identity ([#62](https://github.com/snfx-johaver/snfx-online/issues/62)) ([cd00afc](https://github.com/snfx-johaver/snfx-online/commit/cd00afc9c2f7765d30d3c199fee36f88c11150d3))

## [4.22.3](https://github.com/snfx-johaver/snfx-online/compare/v4.22.2...v4.22.3) (2026-09-02)


### Fixed

* **social:** widen the LinkedIn expiry warning to 21 days ([#61](https://github.com/snfx-johaver/snfx-online/issues/61)) ([e6a5e0e](https://github.com/snfx-johaver/snfx-online/commit/e6a5e0e3ce7bbb34c946bc2e78812456e47675ed))

## [4.22.2](https://github.com/snfx-johaver/snfx-online/compare/v4.22.1...v4.22.2) (2026-09-02)

## [4.22.1](https://github.com/snfx-johaver/snfx-online/compare/v4.22.0...v4.22.1) (2026-09-02)


### Fixed

* **security:** escape quotes in escapeHtml so attributes cannot break out ([#59](https://github.com/snfx-johaver/snfx-online/issues/59)) ([a6fb7bb](https://github.com/snfx-johaver/snfx-online/commit/a6fb7bb802444526696c28e2e21a74227e3c055d)), closes [#58](https://github.com/snfx-johaver/snfx-online/issues/58)

## [4.22.0](https://github.com/snfx-johaver/snfx-online/compare/v4.21.6...v4.22.0) (2026-09-02)


### Added

* **admin:** per-section save, systems in content editor, social icon picker ([#58](https://github.com/snfx-johaver/snfx-online/issues/58)) ([dbc9010](https://github.com/snfx-johaver/snfx-online/commit/dbc901036fc6a84fbe0bed6acb3c1393da1ea14a))

## [4.21.6](https://github.com/snfx-johaver/snfx-online/compare/v4.21.5...v4.21.6) (2026-09-01)

## [4.21.5](https://github.com/snfx-johaver/snfx-online/compare/v4.21.4...v4.21.5) (2026-09-01)


### Fixed

* **settings:** stop silently discarding feature default keys ([#56](https://github.com/snfx-johaver/snfx-online/issues/56)) ([2c3c30f](https://github.com/snfx-johaver/snfx-online/commit/2c3c30fadf29edd2e1c4ed5fd8f21b60e8984f04))

## [4.21.4](https://github.com/snfx-johaver/snfx-online/compare/v4.21.3...v4.21.4) (2026-09-01)


### Maintenance

* **public:** delete unused SNFXUtils and generalise the loaded-but-unused guard ([#55](https://github.com/snfx-johaver/snfx-online/issues/55)) ([6063627](https://github.com/snfx-johaver/snfx-online/commit/6063627e69553946906a19cdc57795c6229c3661))

## [4.21.3](https://github.com/snfx-johaver/snfx-online/compare/v4.21.2...v4.21.3) (2026-09-01)


### Maintenance

* **public:** delete eight unreachable assets and stop shipping unused animation code ([#54](https://github.com/snfx-johaver/snfx-online/issues/54)) ([6e35982](https://github.com/snfx-johaver/snfx-online/commit/6e35982d544d1975f6043496786f2abe2d5455e0))

## [4.21.2](https://github.com/snfx-johaver/snfx-online/compare/v4.21.1...v4.21.2) (2026-09-01)


### Fixed

* **docker:** copy the prepare script into the deps stage ([#53](https://github.com/snfx-johaver/snfx-online/issues/53)) ([5b14271](https://github.com/snfx-johaver/snfx-online/commit/5b14271efb6bc8a465ff7a8c41322102a5c8c5fc))

## [4.21.1](https://github.com/snfx-johaver/snfx-online/compare/v4.21.0...v4.21.1) (2026-09-01)


### Fixed

* **hooks:** make git hooks install, and make pre-commit able to refuse ([#52](https://github.com/snfx-johaver/snfx-online/issues/52)) ([6df349b](https://github.com/snfx-johaver/snfx-online/commit/6df349b3a80f3e597255b131c53c3283e757433b))

## [4.21.0](https://github.com/snfx-johaver/snfx-online/compare/v4.20.0...v4.21.0) (2026-09-01)


### Added

* **admin:** say what an empty section title means ([#51](https://github.com/snfx-johaver/snfx-online/issues/51)) ([99f8ca5](https://github.com/snfx-johaver/snfx-online/commit/99f8ca57931f068700940965d641dc23f0f029ed))

## [4.20.0](https://github.com/snfx-johaver/snfx-online/compare/v4.19.0...v4.20.0) (2026-09-01)


### Added

* **social:** name the cause when a LinkedIn token exchange fails ([#50](https://github.com/snfx-johaver/snfx-online/issues/50)) ([fb4f273](https://github.com/snfx-johaver/snfx-online/commit/fb4f273c3ecdfde884704927a0a8ca4e24bf3feb))

## [4.19.0](https://github.com/snfx-johaver/snfx-online/compare/v4.18.7...v4.19.0) (2026-09-01)


### Added

* **cache:** version every reachable asset and turn strict mode on ([#49](https://github.com/snfx-johaver/snfx-online/issues/49)) ([8d59328](https://github.com/snfx-johaver/snfx-online/commit/8d5932800c0e7fe753bba92008c0567815b9b093))

## [4.18.7](https://github.com/snfx-johaver/snfx-online/compare/v4.18.6...v4.18.7) (2026-09-01)

## [4.18.6](https://github.com/snfx-johaver/snfx-online/compare/v4.18.5...v4.18.6) (2026-09-01)


### Fixed

* **admin:** save social credentials before starting the OAuth flow ([#47](https://github.com/snfx-johaver/snfx-online/issues/47)) ([db9003e](https://github.com/snfx-johaver/snfx-online/commit/db9003edeb3c9d98642a3200f009fe52ce9df5a3))

## [4.18.5](https://github.com/snfx-johaver/snfx-online/compare/v4.18.4...v4.18.5) (2026-09-01)


### Fixed

* **blog:** stop silently discarding a post cover image ([#46](https://github.com/snfx-johaver/snfx-online/issues/46)) ([0f6704d](https://github.com/snfx-johaver/snfx-online/commit/0f6704db2450e408c75d7f99e494316dd3d2c7b1))

## [4.18.4](https://github.com/snfx-johaver/snfx-online/compare/v4.18.3...v4.18.4) (2026-09-01)


### Fixed

* **social:** scope the OAuth state to the provider that minted it ([#45](https://github.com/snfx-johaver/snfx-online/issues/45)) ([dc00a32](https://github.com/snfx-johaver/snfx-online/commit/dc00a322503b01e5257903e4ceb7552fad6ab2b2))

## [4.18.3](https://github.com/snfx-johaver/snfx-online/compare/v4.18.2...v4.18.3) (2026-09-01)


### Fixed

* **frost:** version the AudioWorklet URL so it can be cache-busted ([#44](https://github.com/snfx-johaver/snfx-online/issues/44)) ([3fd58d4](https://github.com/snfx-johaver/snfx-online/commit/3fd58d460164ce9525b47e43bf0aa4844ade9d28))

## [4.18.2](https://github.com/snfx-johaver/snfx-online/compare/v4.18.1...v4.18.2) (2026-09-01)


### Fixed

* **api:** 404 unmatched /api routes instead of serving the SPA shell ([#43](https://github.com/snfx-johaver/snfx-online/issues/43)) ([306b4ca](https://github.com/snfx-johaver/snfx-online/commit/306b4cae4d56e9a69306d6991e0104bdfb051592))

## [4.18.1](https://github.com/snfx-johaver/snfx-online/compare/v4.18.0...v4.18.1) (2026-09-01)


### Fixed

* **ci:** run the integration suites, and fix what running them exposed ([#42](https://github.com/snfx-johaver/snfx-online/issues/42)) ([1d5380c](https://github.com/snfx-johaver/snfx-online/commit/1d5380c22305ab46b01c8c8f4e75da36751c8f73))

## [4.18.0](https://github.com/snfx-johaver/snfx-online/compare/v4.17.0...v4.18.0) (2026-09-01)


### Added

* **admin:** blog post ordering, VAD default, table fit and LinkedIn status ([#41](https://github.com/snfx-johaver/snfx-online/issues/41)) ([fd2aca7](https://github.com/snfx-johaver/snfx-online/commit/fd2aca7ec2271619d36f34f5daaeb1112eb58587))

## [4.17.0](https://github.com/snfx-johaver/snfx-online/compare/v4.16.0...v4.17.0) (2026-09-01)


### Added

* align blog posts with LinkedIn structure and fix the embed ([#40](https://github.com/snfx-johaver/snfx-online/issues/40)) ([5a3887a](https://github.com/snfx-johaver/snfx-online/commit/5a3887a5d4afb80fa4641452fcc5a8dea902fbdf))

## [4.16.0](https://github.com/snfx-johaver/snfx-online/compare/v4.15.0...v4.16.0) (2026-09-01)


### Added

* **compose:** show the snfx favicon on the Unraid Docker page ([#39](https://github.com/snfx-johaver/snfx-online/issues/39)) ([73f3e14](https://github.com/snfx-johaver/snfx-online/commit/73f3e14e2364a8fffadaaf858eb05c6e8a5b6205))

## [4.15.0](https://github.com/snfx-johaver/snfx-online/compare/v4.14.1...v4.15.0) (2026-09-01)


### Added

* **tts:** health-first Frost provider selection behind FROST_ENABLED ([#38](https://github.com/snfx-johaver/snfx-online/issues/38)) ([03e4261](https://github.com/snfx-johaver/snfx-online/commit/03e426153bb057077c3256026eca0484e17549fa))

## [4.14.1](https://github.com/snfx-johaver/snfx-online/compare/v4.14.0...v4.14.1) (2026-09-01)


### Fixed

* **content:** align infra fallback markup with its stored heading ([#37](https://github.com/snfx-johaver/snfx-online/issues/37)) ([3092c39](https://github.com/snfx-johaver/snfx-online/commit/3092c39462bfbee24df9871b86a40ed05273e3d8))

## [4.14.0](https://github.com/snfx-johaver/snfx-online/compare/v4.13.0...v4.14.0) (2026-09-01)


### Added

* **content:** drive builtin section headings from content.json ([#36](https://github.com/snfx-johaver/snfx-online/issues/36)) ([36a2bdc](https://github.com/snfx-johaver/snfx-online/commit/36a2bdc8c56cd727b47e428ebed106a27015ed04))

## [4.13.0](https://github.com/snfx-johaver/snfx-online/compare/v4.12.2...v4.13.0) (2026-09-01)


### Added

* **about:** show CTO, DAD and NERD role tags in about section ([#35](https://github.com/snfx-johaver/snfx-online/issues/35)) ([e23f1d9](https://github.com/snfx-johaver/snfx-online/commit/e23f1d9930a3804b87784c3ecd7274a451959eeb))

## [4.12.2](https://github.com/snfx-johaver/snfx-online/compare/v4.12.1...v4.12.2) (2026-09-01)


### Fixed

* **social:** reject bypassable OAuth state and surface provider errors ([#34](https://github.com/snfx-johaver/snfx-online/issues/34)) ([17fa2d0](https://github.com/snfx-johaver/snfx-online/commit/17fa2d07357892d94645138e24ff2693247b3928))

## [4.12.1](https://github.com/snfx-johaver/snfx-online/compare/v4.12.0...v4.12.1) (2026-09-01)


### Fixed

* **docker:** exclude archives and backup files from the build context ([#33](https://github.com/snfx-johaver/snfx-online/issues/33)) ([c857ccb](https://github.com/snfx-johaver/snfx-online/commit/c857ccbe7f50bbd69edc6c7437822ef39ffbc0db))

## [4.12.0](https://github.com/snfx-johaver/snfx-online/compare/v4.11.4...v4.12.0) (2026-09-01)


### Added

* **music:** logged-in music setting, plus a repo-wide test enrolment guard ([#32](https://github.com/snfx-johaver/snfx-online/issues/32)) ([16a9fff](https://github.com/snfx-johaver/snfx-online/commit/16a9fff2effdecbb572537e69705dfb7b7f1a6bd))

## [4.11.4](https://github.com/snfx-johaver/snfx-online/compare/v4.11.3...v4.11.4) (2026-09-01)


### Fixed

* **compose:** take the bind address and Kometa host paths from .env ([#31](https://github.com/snfx-johaver/snfx-online/issues/31)) ([ab3827e](https://github.com/snfx-johaver/snfx-online/commit/ab3827edab1a5c49ce821481465b558c06f3649e))

## [4.11.3](https://github.com/snfx-johaver/snfx-online/compare/v4.11.2...v4.11.3) (2026-09-01)


### Fixed

* **auth:** bind Microsoft ID tokens to configured audience ([#30](https://github.com/snfx-johaver/snfx-online/issues/30)) ([4d9b89f](https://github.com/snfx-johaver/snfx-online/commit/4d9b89f0ccead9dd0dbf4233fbf2add9a0fbdbcd))

## [4.11.2](https://github.com/snfx-johaver/snfx-online/compare/v4.11.1...v4.11.2) (2026-09-01)


### Fixed

* **compose:** take the database endpoint from .env instead of hardcoding it ([1a26eb2](https://github.com/snfx-johaver/snfx-online/commit/1a26eb288c32d3cf2ec9099cd841bee4d9499c67)), closes [#29](https://github.com/snfx-johaver/snfx-online/issues/29)

## [4.11.1](https://github.com/snfx-johaver/snfx-online/compare/v4.11.0...v4.11.1) (2026-09-01)


### Fixed

* **frost:** seed KEEPER WORK and KEEPER LIFE to match the live council ([0eb88e5](https://github.com/snfx-johaver/snfx-online/commit/0eb88e505ed2a6c068a87af3b0bd70b36b128995)), closes [#28](https://github.com/snfx-johaver/snfx-online/issues/28)

## [4.11.0](https://github.com/snfx-johaver/snfx-online/compare/v4.10.1...v4.11.0) (2026-09-01)


### Added

* **kometa:** add per-list alphabetical sort to the people editor ([#27](https://github.com/snfx-johaver/snfx-online/issues/27)) ([4408093](https://github.com/snfx-johaver/snfx-online/commit/4408093acabc6ca322820e86813f5697f487fc49))

## [4.10.1](https://github.com/snfx-johaver/snfx-online/compare/v4.10.0...v4.10.1) (2026-08-31)


### Fixed

* **kometa:** correct log parsing against real output and add admin template card ([#26](https://github.com/snfx-johaver/snfx-online/issues/26)) ([219a02f](https://github.com/snfx-johaver/snfx-online/commit/219a02f61c3a856df25cb7ea70ad8a0c21e03e79)), closes [#25](https://github.com/snfx-johaver/snfx-online/issues/25) [#25](https://github.com/snfx-johaver/snfx-online/issues/25)

## [4.10.0](https://github.com/snfx-johaver/snfx-online/compare/v4.9.1...v4.10.0) (2026-08-31)


### Added

* **kometa:** add authenticated Kometa page replacing kometa-web ([7a8d4c1](https://github.com/snfx-johaver/snfx-online/commit/7a8d4c11569000825a7e1a209188cafafc1e9cc3))

## [4.9.1](https://github.com/snfx-johaver/snfx-online/compare/v4.9.0...v4.9.1) (2026-08-29)

## [4.9.0](https://github.com/snfx-johaver/snfx-online/compare/v4.8.4...v4.9.0) (2026-08-29)


### Added

* **ci:** require a ?v= bump when a shipped asset under public/ changes ([c8e294c](https://github.com/snfx-johaver/snfx-online/commit/c8e294c2be3cad3ce9ff5d7d448c68e62ae874ad))

## [4.8.4](https://github.com/snfx-johaver/snfx-online/compare/v4.8.3...v4.8.4) (2026-08-29)


### Fixed

* **server:** permit googletagmanager as an image source in the CSP ([358334a](https://github.com/snfx-johaver/snfx-online/commit/358334aa24611a8cdec5b621b7014f36f3ef9ae4))

## [4.8.3](https://github.com/snfx-johaver/snfx-online/compare/v4.8.2...v4.8.3) (2026-08-29)


### Fixed

* **frost:** bump the frost module version so the parse fix reaches cached browsers ([7535f52](https://github.com/snfx-johaver/snfx-online/commit/7535f5295b39118b856efadb13de61f26d7a139f))

## [4.8.2](https://github.com/snfx-johaver/snfx-online/compare/v4.8.1...v4.8.2) (2026-08-29)


### Fixed

* **server:** permit Google Analytics origins in the Content-Security-Policy ([f2f2444](https://github.com/snfx-johaver/snfx-online/commit/f2f24443dd547dfcab51bfbbd6d8c16d6685b7f6))

## [4.8.1](https://github.com/snfx-johaver/snfx-online/compare/v4.8.0...v4.8.1) (2026-08-29)


### Fixed

* **frost:** restore the voice module by removing duplicate declarations ([0dcce19](https://github.com/snfx-johaver/snfx-online/commit/0dcce194770853312145917f7f7565b3873b39c5))

## [4.8.0](https://github.com/snfx-johaver/snfx-online/compare/v4.7.6...v4.8.0) (2026-08-28)


### Added

* **server:** redirect the snfx.nl apex to the canonical www host ([5f89be5](https://github.com/snfx-johaver/snfx-online/commit/5f89be5fb3519be23e174f3bac2640ae5c9c5035))

## [4.7.6](https://github.com/snfx-johaver/snfx-online/compare/v4.7.5...v4.7.6) (2026-08-28)


### Documentation

* correct the project structure tree against the actual repo ([#17](https://github.com/snfx-johaver/snfx-online/issues/17)) ([1c580ba](https://github.com/snfx-johaver/snfx-online/commit/1c580babf61ed6c0c1204651452d041ba1c7fd9c))

## [4.7.5](https://github.com/snfx-johaver/snfx-online/compare/v4.7.4...v4.7.5) (2026-08-28)


### Changed

* **deploy:** move the compose file and dockerfile to the repo root ([#16](https://github.com/snfx-johaver/snfx-online/issues/16)) ([4f7639f](https://github.com/snfx-johaver/snfx-online/commit/4f7639ff32989fe4ad0de7a792964fcbb37e7452))

## [4.7.4](https://github.com/snfx-johaver/snfx-online/compare/v4.7.3...v4.7.4) (2026-08-28)


### Fixed

* **deploy:** guard the compose template, and actually run the guards in CI ([#15](https://github.com/snfx-johaver/snfx-online/issues/15)) ([55c1425](https://github.com/snfx-johaver/snfx-online/commit/55c1425e597a2274f2af8cd013c643dbf655f02f))

## [4.7.3](https://github.com/snfx-johaver/snfx-online/compare/v4.7.2...v4.7.3) (2026-08-28)


### Fixed

* track the dockerfile and keep the attribution file in the build context ([#14](https://github.com/snfx-johaver/snfx-online/issues/14)) ([4c0dd93](https://github.com/snfx-johaver/snfx-online/commit/4c0dd9382055a0b40316feb20beb7aa59b26c05e))

## [4.7.2](https://github.com/snfx-johaver/snfx-online/compare/v4.7.1...v4.7.2) (2026-08-28)


### Fixed

* stop publishing redis to the lan and track the compose topology ([#13](https://github.com/snfx-johaver/snfx-online/issues/13)) ([e4de410](https://github.com/snfx-johaver/snfx-online/commit/e4de41072c3c7b91dfd2ca73cd268b736d31d090))

## [4.7.1](https://github.com/snfx-johaver/snfx-online/compare/v4.7.0...v4.7.1) (2026-08-28)


### Fixed

* default redis to the compose alias instead of the withdrawn port ([191dc2b](https://github.com/snfx-johaver/snfx-online/commit/191dc2b78e783c552b61f4da4f0f8ce4bcd857cc))


### Documentation

* correct the redis and app port references in the runbook ([2fae179](https://github.com/snfx-johaver/snfx-online/commit/2fae1797b573d401214e991c2baef9c3a2599ff2))

## [4.7.0](https://github.com/snfx-johaver/snfx-online/compare/v4.6.2...v4.7.0) (2026-08-28)


### Added

* reconcile scheduled social posts on boot ([1cdb94a](https://github.com/snfx-johaver/snfx-online/commit/1cdb94a71e9aab2ca9bb1cc0d00b1d862f70b549))


### Fixed

* enforce one session rule and exact websocket origins ([efa9a13](https://github.com/snfx-johaver/snfx-online/commit/efa9a13fbf259ec2f0c3e98b43f1f2810d0a1945))
* quote the commit-msg hook argument so paths with spaces work ([569e2c7](https://github.com/snfx-johaver/snfx-online/commit/569e2c70496bdc53df2f04febc010a116a7a0593))
* recolour the favicon to a snow fox ([40424d0](https://github.com/snfx-johaver/snfx-online/commit/40424d08599ba947fbea9374b4155f54c978677d)), closes [#x1F98](https://github.com/snfx-johaver/snfx-online/issues/x1F98)
* recolour the inline fox emoji to match the snow fox favicon ([23ac872](https://github.com/snfx-johaver/snfx-online/commit/23ac872034d82ad10213e89ee55329acab60286f))


### Documentation

* correct stale redis and origin guidance in env example ([b3425fa](https://github.com/snfx-johaver/snfx-online/commit/b3425fa0c7a4e676ca17f0bd2f35b3a0f845a7ad))
* record the hardened trust boundaries ([ee6c523](https://github.com/snfx-johaver/snfx-online/commit/ee6c523437fdc7cc01f0dd45cccde979bbc4e663))


### Maintenance

* sync package-lock version with package.json ([b5e06ae](https://github.com/snfx-johaver/snfx-online/commit/b5e06ae5e2ecbc2c012ba7d0ce241de995bbbd4f))

## [4.6.2](https://github.com/snfx-johaver/snfx-online/compare/v4.6.1...v4.6.2) (2026-08-27)


### Fixed

* require csrf tokens on the social and tubeqr sub-routers ([4a5b3fa](https://github.com/snfx-johaver/snfx-online/commit/4a5b3fad25af9d7e2fa4d51f1af32fa9b40459cd))

## [4.6.1](https://github.com/snfx-johaver/snfx-online/compare/v4.6.0...v4.6.1) (2026-08-27)

## [4.6.0](https://github.com/snfx-johaver/snfx-online/compare/v4.5.2...v4.6.0) (2026-08-27)


### Added

* show an at-a-glance synopsis on command center cards ([4161894](https://github.com/snfx-johaver/snfx-online/commit/4161894f432167935f30c091b368c47ff48a4fd1))

## [4.5.2](https://github.com/snfx-johaver/snfx-online/compare/v4.5.1...v4.5.2) (2026-08-27)

## [4.5.1](https://github.com/snfx-johaver/snfx-online/compare/v4.5.0...v4.5.1) (2026-08-27)

## [4.5.0](https://github.com/snfx-johaver/snfx-online/compare/v4.4.1...v4.5.0) (2026-08-27)


### Added

* add per-agent board index with categories, pinning and filtering ([6c921dc](https://github.com/snfx-johaver/snfx-online/commit/6c921dca340ff5a41937dd830d91cbf9b97055dc))


### Fixed

* close websocket auth bypass, markdown dos and upload xss vectors ([14cb489](https://github.com/snfx-johaver/snfx-online/commit/14cb48966ace9b85ebb2fab163a636bb71c1c3a3))
* detect degraded client ip attribution behind the proxy ([f91f79d](https://github.com/snfx-johaver/snfx-online/commit/f91f79d51438fc6798c8ac132033ebd93ea944f2))
* keep balanced parentheses in board markdown urls ([b14c798](https://github.com/snfx-johaver/snfx-online/commit/b14c798e8c7a642a4c047226175f430b76ebc603))
* set secure session cookie in production and return 413 on oversized bodies ([dca0ee7](https://github.com/snfx-johaver/snfx-online/commit/dca0ee7234cc6e04c970c98e31d7ed416482e371))


### Documentation

* add security testing runbook and contract audit suite ([a0e23ac](https://github.com/snfx-johaver/snfx-online/commit/a0e23acbe1f6e1b1eb89edde859bcab4712035db))

## [4.4.1](https://github.com/snfx-johaver/snfx-online/compare/v4.4.0...v4.4.1) (2026-08-27)


### Fixed

* support board images and stop frost wake word retriggering ([3f7a67b](https://github.com/snfx-johaver/snfx-online/commit/3f7a67b28157f6882890070c475bdc1434628bf7))

## [4.4.0](https://github.com/snfx-johaver/snfx-online/compare/v4.3.4...v4.4.0) (2026-08-27)


### Added

* add frost command center behind auth with token-gated ingest ([de6c97f](https://github.com/snfx-johaver/snfx-online/commit/de6c97ffa453df12622d5bdd9f9813346741d94b))


### Fixed

* **security:** enforce authOnly sections server-side on /api/content ([aa17611](https://github.com/snfx-johaver/snfx-online/commit/aa1761109c3627d54ee1a1c91ac4ef581b51241e))

## [4.3.4](https://github.com/snfx-johaver/snfx-online/compare/v4.3.3...v4.3.4) (2026-08-26)


### Changed

* **admin:** decouple admin panel from shared components.css ([ca77818](https://github.com/snfx-johaver/snfx-online/commit/ca77818033f7f52ab66990a0083d618fdee406df))

## [4.3.3](https://github.com/snfx-johaver/snfx-online/compare/v4.3.2...v4.3.3) (2026-08-26)


### Fixed

* **admin:** bind template card clicks via delegation so pages can be created ([c9247a0](https://github.com/snfx-johaver/snfx-online/commit/c9247a000defd63bba0e35f5eb3d41b62bdf4bf7))

## [4.3.2](https://github.com/snfx-johaver/snfx-online/compare/v4.3.1...v4.3.2) (2026-08-26)


### Fixed

* **admin:** repair add page modal, toggle rendering, and form accessibility ([558bd95](https://github.com/snfx-johaver/snfx-online/commit/558bd957d146325095159c36fb0cf26a6a079931))
* **frost:** stop double TTS playback during voice conversations ([6cc176a](https://github.com/snfx-johaver/snfx-online/commit/6cc176a18c42c425ae21ddfbde6fda27118b27db))
* **social:** let REDIS_HOST and REDIS_PORT override saved settings ([f76e81f](https://github.com/snfx-johaver/snfx-online/commit/f76e81f71afbc0770af15acc22812a7959ff2e7a))
* **web:** correct xbox social icon and resolve it by url ([62129b2](https://github.com/snfx-johaver/snfx-online/commit/62129b2b36e4298e35f3c8c4312253078d6354e9))


### Maintenance

* **content:** update contact email and social links ([ffd3b2a](https://github.com/snfx-johaver/snfx-online/commit/ffd3b2acad9c08516b345babdfa8e31e93f0c2b8))
* make husky prepare script tolerate a missing husky binary ([0792af0](https://github.com/snfx-johaver/snfx-online/commit/0792af00c697098105be001eca1b6671cbd899e5))

## [4.3.1](https://github.com/snfx-johaver/snfx-online/compare/v4.3.0...v4.3.1) (2026-08-26)


### Fixed

* tts autoplay and hallucination filter improvements ([95185fb](https://github.com/snfx-johaver/snfx-online/commit/95185fb71c2f9de214122357dabd26de4088ab54))

## [4.3.0](https://github.com/snfx-johaver/snfx-online/compare/v4.2.0...v4.3.0) (2026-08-26)


### Added

* continuous conversation mode on mic button ([b09ebbf](https://github.com/snfx-johaver/snfx-online/commit/b09ebbf5c5b09d61850afafcb3633a07836cab26))


### Fixed

* tts playback, whisper hallucinations, chat panel width ([e723a69](https://github.com/snfx-johaver/snfx-online/commit/e723a69b2efe65c08e606a98114b5d6998ee98a4))

## [4.2.0](https://github.com/snfx-johaver/snfx-online/compare/v4.1.0...v4.2.0) (2026-08-25)


### Added

* **ai:** add multi-provider pipeline support (local/OpenAI/Anthropic) ([c3a07c1](https://github.com/snfx-johaver/snfx-online/commit/c3a07c1c3e61f24cece123c2670b93476022c837))

## [4.1.0](https://github.com/snfx-johaver/snfx-online/compare/v4.0.1...v4.1.0) (2026-08-25)


### Added

* integrate Coqui XTTS as default TTS with Frost voice ([8f477eb](https://github.com/snfx-johaver/snfx-online/commit/8f477eb65753ee8255d70a5e5b5542076270b663))

## [4.0.1](https://github.com/snfx-johaver/snfx-online/compare/v4.0.0...v4.0.1) (2026-06-10)


### Maintenance

* align local config and media handling ([4d83caa](https://github.com/snfx-johaver/snfx-online/commit/4d83caa67889cac773ea2966d64375fdf1900efb))

## 4.0.0 (2026-06-10)


### ⚠ BREAKING CHANGES

* modernize WebGL admin and systems carousel

### Added

* **admin:** add version info display in logs panel ([2843838](https://github.com/snfx-johaver/snfx-online/commit/284383847244e8455547757026a600426fdd92b1))
* integrate linkedin formatter ([db64e60](https://github.com/snfx-johaver/snfx-online/commit/db64e6033eff3304d0c59a5741025d11ee952578))
* modernize theme system with 3-state light/dark/auto toggle ([9e1fd73](https://github.com/snfx-johaver/snfx-online/commit/9e1fd73e83204fd3768671977e8213765a4b7c03))
* modernize WebGL admin and systems carousel ([646c70a](https://github.com/snfx-johaver/snfx-online/commit/646c70af8304fffbd52dd61978b1f39c0f6d9193))


### Fixed

* force TubeQR downloads to mp4 and mp3 ([ccefee4](https://github.com/snfx-johaver/snfx-online/commit/ccefee432155886b97293bbe0d733337180c56f4))
* update site deployment fixes ([f5ca489](https://github.com/snfx-johaver/snfx-online/commit/f5ca489f8d187b62079cfe9ea363cf7d98851943))


### Changed

* unify UI/UX with shared /ui/ design system ([a8e187c](https://github.com/snfx-johaver/snfx-online/commit/a8e187c30718b6932eb8f1105717287c86bfe15b))
* **v1.1.0:** PostgreSQL-only auth, remove dual-write, add audit logging ([5100108](https://github.com/snfx-johaver/snfx-online/commit/51001086edc17b7e016a5eb98619e6173669e694))


### Maintenance

* add automated versioning with conventional commits, changelog, and GitHub Actions ([4c9a7f5](https://github.com/snfx-johaver/snfx-online/commit/4c9a7f5dd1956fdd1ea1f4dd50072ea08f17cfeb))
* **release:** 1.1.1 ([18b2f53](https://github.com/snfx-johaver/snfx-online/commit/18b2f53b5ef9e7884213d81382c7c4078265889d))
* **release:** 1.2.0 ([8d59578](https://github.com/snfx-johaver/snfx-online/commit/8d59578c6f04ab3e31471a2e5a49435e69c6f99d))
* **release:** 1.2.1 ([835982b](https://github.com/snfx-johaver/snfx-online/commit/835982b2163497ffc9e4eb25952ebad348e0024e))
* **release:** 3.0.0 ([787a4f6](https://github.com/snfx-johaver/snfx-online/commit/787a4f6bd9559f768e0a19996abfc533124aec02))
* **release:** 3.0.1 ([bae6717](https://github.com/snfx-johaver/snfx-online/commit/bae67174acbc88a65e9a06ff7313b134333b5b0c))
* **release:** 3.0.2 ([db4501d](https://github.com/snfx-johaver/snfx-online/commit/db4501de75aabd120a6001618f9709bae3275f31))

## [3.0.2](https://github.com/snfx-johaver/snfx-online/compare/v3.0.1...v3.0.2) (2026-06-06)


### Fixed

* update site deployment fixes ([f5ca489](https://github.com/snfx-johaver/snfx-online/commit/f5ca489f8d187b62079cfe9ea363cf7d98851943))

## [3.0.1](https://github.com/snfx-johaver/snfx-online/compare/v3.0.0...v3.0.1) (2026-06-06)


### Added

- Audit Trail delete controls for single entries and full clearing.
- WYSIWYG Social Scheduler editor with failed/scheduled post diagnostics and edit/retry/delete actions.
- Top navigation controls in the blog reader overlay.

### Changed

- Redis queue status now uses persisted admin settings across dashboard, integrations, and scheduling backend.
- Google Analytics is managed only from Integrations.
- Admin AI integration label is now LocalAI & Ollama.

### Fixed

* force TubeQR downloads to mp4 and mp3 ([ccefee4](https://github.com/snfx-johaver/snfx-online/commit/ccefee432155886b97293bbe0d733337180c56f4))
- Light-mode contact icon visibility.
- Mobile Systems carousel tile overlap.
- Pagination and sticky save button visibility in admin panels.

## [3.0.0](https://github.com/snfx-johaver/snfx-online/compare/v1.2.1...v3.0.0) (2026-06-06)


### ⚠ BREAKING CHANGES

* modernize WebGL admin and systems carousel

### Added

* modernize WebGL admin and systems carousel ([646c70a](https://github.com/snfx-johaver/snfx-online/commit/646c70af8304fffbd52dd61978b1f39c0f6d9193))

## [2.0.0] — 2026-06-06

### Breaking Changes

- **Admin is now full WebGL** — same Three.js renderer/scene as main site renders behind admin panels
- **Texture path changed** — `/model-texture/` removed; textures now served from `/images/`
- **CSS architecture** — admin.css rewritten with glass-morphism, transparent backgrounds, and loader styles

### Added

- WebGL 3D scene on admin pages (canvas, loader, glass-morphism overlays)
- Mobile hamburger menu for admin sidebar (slide-in from left at ≤768px)
- Adaptive FPS monitoring with automatic quality presets (high/medium/low)
- Skip-to-content link for keyboard/screen reader accessibility
- `prefers-reduced-motion` CSS kill-switch (disables all animations)
- Scene.js renders single static frame when reduced motion is preferred
- Keyboard Escape closes mobile menus (main site + admin)
- `aria-expanded` toggling on menu buttons
- `aria-hidden="true"` on WebGL canvas elements
- 480px breakpoint for small phone screens
- Touch targets bumped to 44px minimum on mobile
- Animation module architecture (`/ui/animations/`) — ES modules for bubbles, snowflakes, jellyfish, helix, particle swirl
- Helix configuration docs (VISUAL-ONLY, no audio reactivity)
- Particle swirl configuration docs (AUDIO-REACTIVE)

### Changed

- Digital Spine (helix) is now visual-only — audio reactivity removed from helix rotation/brightness
- SpineFlowParticles remain the only audio-reactive element (responds to `audioHigh`)
- Sidebar uses glass-morphism (`backdrop-filter: blur(16px)`) with transparent background
- Login container uses glass-morphism over WebGL scene
- Admin layout uses `z-index` layering over fixed WebGL canvas
- Admin responsive: sidebar slides off-canvas on mobile instead of collapsing to 60px icons
- Docker build context changed to repo root (Deployment/Dockerfile references `..`)
- `.dockerignore` updated: excludes wakeword/, tests/, bin/, .env files

### Fixed

- CSRF token race condition: explicit `session.save()` before responding
- Admin double-login issue: session persists correctly after `session.regenerate()`
- admin.css encoding corruption (PowerShell UTF-8 garbling) — file rewritten cleanly
- Texture preview in admin settings now uses `/images/` path

### Removed

- `/public/model-texture/` directory (files moved to `/public/images/`)
- Audio reactivity from DigitalSpine class (helix no longer reacts to music)

## [1.2.1](https://github.com/snfx-johaver/snfx-online/compare/v1.2.0...v1.2.1) (2026-06-06)


### Changed

* unify UI/UX with shared /ui/ design system ([a8e187c](https://github.com/snfx-johaver/snfx-online/commit/a8e187c30718b6932eb8f1105717287c86bfe15b))

## [1.2.0](https://github.com/snfx-johaver/snfx-online/compare/v1.1.1...v1.2.0) (2026-06-06)


### Added

* modernize theme system with 3-state light/dark/auto toggle ([9e1fd73](https://github.com/snfx-johaver/snfx-online/commit/9e1fd73e83204fd3768671977e8213765a4b7c03))

## [1.1.1](https://github.com/snfx-johaver/snfx-online/compare/v1.1.0...v1.1.1) (2026-06-06)

## [1.1.0] — 2026-06-06

### Changed

- **BREAKING:** Authentication moved from `users.json` to PostgreSQL `admin_users` table
- **BREAKING:** JSON dual-write (`DAL_DUAL_WRITE`, `DAL_PREFER_PG`) removed entirely
- Posts and users now read/write PostgreSQL only
- JSON files retained only for `content.json` and `settings.json`
- DAL rewritten: PG-only, no fallback

### Added

- `admin_users` table with bcrypt password storage
- `audit_log` table (append-only) tracking all admin actions
- Audit Trail panel in admin UI with filtering and pagination
- Migration script: `migrate/migrate-users.js`
- SQL migration: `migrate/002_auth_audit.sql`
- DAL functions: `users.getByUsername`, `verifyPassword`, `createUser`, `updatePassword`
- Audit logging on: login, credential change, content/settings/integrations updates, post CRUD, user management, TubeQR downloads
- Version info display in admin logs panel

### Removed

- `users.json` authentication
- `DAL_DUAL_WRITE` / `DAL_PREFER_PG` env vars
- JSON fallback for posts and users

## [1.0.0] — 2026-06-06

### Added

- Initial release: Node.js/Express backend with WebGL frontend
- PostgreSQL data access layer
- Redis/BullMQ job queue for social publishing
- Social module (LinkedIn, Instagram providers)
- Admin panel with dashboard, content editor, blog, integrations, logs
- Wake-word detection system (Frost)
- TubeQR app (YouTube downloader + QR generator)
- Microsoft OAuth2 PKCE login
- Rate limiting, CSRF protection, Helmet security headers
- `.env`-based configuration with `dotenv`
