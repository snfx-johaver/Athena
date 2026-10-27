ARG NATIVE_BASE
FROM ${NATIVE_BASE}
USER root
COPY maintenance-config.cjs maintenance-config.mjs /tmp/snfx-maintenance/
RUN node /tmp/snfx-maintenance/maintenance-config.cjs --image-build /app \
    && node --check /app/dist/snfx-maintenance-config.mjs \
    && node --check /app/dist/gateway-suspend-coordinator-T1XVdZkG.mjs \
    && node --check /app/dist/gateway-work-admission-BI6ttcDD.mjs \
    && node --check /app/dist/suspend-DmuAr7Ua.mjs \
    && node --check /app/dist/server-methods-BX0E4PSb.mjs \
    && node --check /app/dist/core-method-policy-DkntKRY_.mjs \
    && node --check /app/dist/config-BbCfeRqf.mjs
LABEL org.snfx.maintenance-config="lease-owned-workshop-cas-v1"
USER node
