# Changelog

All notable changes to SNFX Online are documented here.
This project follows [Semantic Versioning](https://semver.org/) and [Conventional Commits](https://www.conventionalcommits.org/).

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
