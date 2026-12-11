'use strict';
/*
 * The shared-plan file (`.integraplan`, src/main/goals/share.js) declared in an app's Info.plist,
 * so Finder shows it as an Integra plan and a double-click opens it in Integra — where it is
 * imported only after the same confirmation as Goals → Import a plan.
 */
const { execFileSync } = require('node:child_process');

const UTI = 'com.integra.plan';
const VAULT_UTI = 'com.integra.vault-package';
const ATLAS_UTI = 'com.integra.atlas';

function declarePlanDocument(plist) {
  const buddy = (command) => execFileSync('/usr/libexec/PlistBuddy', ['-c', command, plist], { stdio: ['ignore', 'ignore', 'pipe'] });
  for (const key of ['CFBundleDocumentTypes', 'UTExportedTypeDeclarations']) { try { buddy(`Delete :${key}`); } catch { /* absent */ } }
  for (const command of [
    'Add :UTExportedTypeDeclarations array',
    'Add :UTExportedTypeDeclarations:0 dict',
    `Add :UTExportedTypeDeclarations:0:UTTypeIdentifier string ${UTI}`,
    'Add :UTExportedTypeDeclarations:0:UTTypeDescription string Integra plan',
    'Add :UTExportedTypeDeclarations:0:UTTypeConformsTo array',
    'Add :UTExportedTypeDeclarations:0:UTTypeConformsTo:0 string public.data',
    'Add :UTExportedTypeDeclarations:0:UTTypeTagSpecification dict',
    'Add :UTExportedTypeDeclarations:0:UTTypeTagSpecification:public.filename-extension array',
    'Add :UTExportedTypeDeclarations:0:UTTypeTagSpecification:public.filename-extension:0 string integraplan',
    'Add :CFBundleDocumentTypes array',
    'Add :CFBundleDocumentTypes:0 dict',
    'Add :CFBundleDocumentTypes:0:CFBundleTypeName string Integra plan',
    'Add :CFBundleDocumentTypes:0:CFBundleTypeRole string Viewer',
    'Add :CFBundleDocumentTypes:0:LSHandlerRank string Owner',
    'Add :CFBundleDocumentTypes:0:LSItemContentTypes array',
    `Add :CFBundleDocumentTypes:0:LSItemContentTypes:0 string ${UTI}`,
    // Plan 06 §5.9: a whole vault as one package.
    'Add :UTExportedTypeDeclarations:1 dict',
    `Add :UTExportedTypeDeclarations:1:UTTypeIdentifier string ${VAULT_UTI}`,
    'Add :UTExportedTypeDeclarations:1:UTTypeDescription string Integra vault package',
    'Add :UTExportedTypeDeclarations:1:UTTypeConformsTo array',
    'Add :UTExportedTypeDeclarations:1:UTTypeConformsTo:0 string public.data',
    'Add :UTExportedTypeDeclarations:1:UTTypeTagSpecification dict',
    'Add :UTExportedTypeDeclarations:1:UTTypeTagSpecification:public.filename-extension array',
    'Add :UTExportedTypeDeclarations:1:UTTypeTagSpecification:public.filename-extension:0 string integravault',
    'Add :CFBundleDocumentTypes:1 dict',
    'Add :CFBundleDocumentTypes:1:CFBundleTypeName string Integra vault package',
    'Add :CFBundleDocumentTypes:1:CFBundleTypeRole string Viewer',
    'Add :CFBundleDocumentTypes:1:LSHandlerRank string Owner',
    'Add :CFBundleDocumentTypes:1:LSItemContentTypes array',
    `Add :CFBundleDocumentTypes:1:LSItemContentTypes:0 string ${VAULT_UTI}`,
    // Plan 02 §5.7: an atlas as one package.
    'Add :UTExportedTypeDeclarations:2 dict',
    `Add :UTExportedTypeDeclarations:2:UTTypeIdentifier string ${ATLAS_UTI}`,
    'Add :UTExportedTypeDeclarations:2:UTTypeDescription string Integra atlas',
    'Add :UTExportedTypeDeclarations:2:UTTypeConformsTo array',
    'Add :UTExportedTypeDeclarations:2:UTTypeConformsTo:0 string public.data',
    'Add :UTExportedTypeDeclarations:2:UTTypeTagSpecification dict',
    'Add :UTExportedTypeDeclarations:2:UTTypeTagSpecification:public.filename-extension array',
    'Add :UTExportedTypeDeclarations:2:UTTypeTagSpecification:public.filename-extension:0 string integraatlas',
    'Add :CFBundleDocumentTypes:2 dict',
    'Add :CFBundleDocumentTypes:2:CFBundleTypeName string Integra atlas',
    'Add :CFBundleDocumentTypes:2:CFBundleTypeRole string Viewer',
    'Add :CFBundleDocumentTypes:2:LSHandlerRank string Owner',
    'Add :CFBundleDocumentTypes:2:LSItemContentTypes array',
    `Add :CFBundleDocumentTypes:2:LSItemContentTypes:0 string ${ATLAS_UTI}`,
  ]) buddy(command);
}

module.exports = { declarePlanDocument, UTI };
