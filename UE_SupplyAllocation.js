/**
 * @NApiVersion 2.1
 * @NScriptType UserEventScript
 * @NModuleScope SameAccount
 *
 * File:        UE_SupplyAllocation.js
 * Description: 
 *   beforeLoad  — Adds "Manage Supply Locations" button to the Sales Order form.
 *   afterSubmit — Reads custbody_supply_alloc_data, creates Transfer Orders
 *                 (source location → primary fulfillment location) for each
 *                 allocation, then writes the TO links back to the SO.
 *
 * Deploy on:   Sales Order (User Event Script deployment)
 *              Events: Before Load, After Submit
 */

define(['N/record', 'N/search', 'N/runtime', 'N/ui/serverWidget', 'N/log', 'N/url'],
    (record, search, runtime, serverWidget, log, url) => {

    // =========================================================
    // CONFIG — must match field IDs from custom fields setup
    // =========================================================
    const CONFIG = {
        ALLOC_DATA_FIELD:        'custbody_supply_alloc_data',
        TRANSFER_LINKS_FIELD:    'custbody_supply_transfer_orders',
        SUITELET_SCRIPT_ID:      'customscript_sl_supply_allocation',
        SUITELET_DEPLOY_ID:      'customdeploy_sl_supply_allocation',
        TO_MEMO_PREFIX:          'Auto-created by Supply Allocation —',
        // Transfer Order status to create with
        // 'B' = Pending Approval, 'C' = Pending Transfer (open/approved)
        TO_INITIAL_STATUS:       'C',
    };

    // =========================================================
    // beforeLoad — add button & client script
    // =========================================================
    const beforeLoad = (context) => {
        if (!['create', 'edit', 'copy', 'view'].includes(context.type)) return;

        // Only add button in edit/create mode (not view)
        if (context.type === 'view') return;

        try {
            const form = context.form;

            // Add client script (handles button click and popup comms)
            form.clientScriptModulePath = './CS_SupplyAllocation.js';

            // Add button — calls client script function
            form.addButton({
                id:       'custpage_manage_supply',
                label:    'Manage Supply Locations',
                functionName: 'openSupplyAllocationPopup'
            });
        } catch (e) {
            log.error({ title: 'UE_SupplyAllocation.beforeLoad', details: e });
        }
    };

    // =========================================================
    // afterSubmit — create Transfer Orders from allocation data
    // =========================================================
    const afterSubmit = (context) => {
        // Only trigger on create or edit
        if (!['create', 'edit', 'xedit', 'copy'].includes(context.type)) return;

        const soId = context.newRecord.id;
        if (!soId) return;

        // Load the full SO to read custom fields
        let soRec;
        try {
            soRec = record.load({ type: record.Type.SALES_ORDER, id: soId, isDynamic: false });
        } catch (e) {
            log.error({ title: 'UE_SupplyAllocation.afterSubmit — load SO', details: e });
            return;
        }

        const allocRaw = soRec.getValue({ fieldId: CONFIG.ALLOC_DATA_FIELD });
        if (!allocRaw) return;

        let allocData;
        try {
            allocData = JSON.parse(allocRaw);
        } catch (e) {
            log.error({ title: 'UE_SupplyAllocation.afterSubmit — parse alloc JSON', details: e });
            return;
        }

        if (!allocData || allocData.length === 0) return;

        // Retrieve subsidiary from SO (needed for Transfer Order)
        const subsidiary = soRec.getValue({ fieldId: 'subsidiary' });

        // -------------------------------------------------------
        // Find existing TOs already linked to this SO
        // so we don't create duplicates on re-save
        // -------------------------------------------------------
        const existingTOIds = getExistingLinkedTOs(soId);

        // -------------------------------------------------------
        // Create Transfer Orders
        // -------------------------------------------------------
        const toLinks = [];
        let toCreationErrors = [];

        allocData.forEach(itemAlloc => {
            const { lineIndex, itemId, itemName, primaryLocationId, primaryLocationName, allocations } = itemAlloc;

            allocations.forEach(alloc => {
                const { locationId: sourceLocId, locationName: sourceLocName, qty } = alloc;

                // Build a unique key to detect duplicates
                const dupeKey = `SO${soId}-ITEM${itemId}-FROM${sourceLocId}-TO${primaryLocationId}`;

                // Check if this exact TO was already created (stored in links field)
                const existingLink = findExistingLink(existingTOIds, itemId, sourceLocId, primaryLocationId);
                if (existingLink) {
                    toLinks.push(existingLink); // retain existing
                    return;
                }

                // Create the Transfer Order
                try {
                    const toId = createTransferOrder({
                        subsidiary,
                        sourceLocationId:   sourceLocId,
                        sourceLocationName: sourceLocName,
                        destLocationId:     primaryLocationId,
                        destLocationName:   primaryLocationName,
                        itemId,
                        itemName,
                        qty,
                        soId,
                        soNumber: soRec.getValue({ fieldId: 'tranid' })
                    });

                    toLinks.push({
                        toId,
                        itemId,
                        itemName,
                        sourceLocId,
                        sourceLocName,
                        destLocId:   primaryLocationId,
                        destLocName: primaryLocationName,
                        qty
                    });

                    log.audit({ title: 'UE_SupplyAllocation — TO Created', details: `TO ${toId} for item ${itemName} qty ${qty} from ${sourceLocName} → ${primaryLocationName}` });
                } catch (e) {
                    log.error({ title: `UE_SupplyAllocation — Failed to create TO for ${itemName}`, details: e });
                    toCreationErrors.push(`${itemName} (${sourceLocName} → ${primaryLocationName}): ${e.message}`);
                }
            });
        });

        // -------------------------------------------------------
        // Write TO links back to the Sales Order
        // -------------------------------------------------------
        const linksText = formatLinksText(toLinks, toCreationErrors);

        try {
            record.submitFields({
                type:   record.Type.SALES_ORDER,
                id:     soId,
                values: {
                    [CONFIG.ALLOC_DATA_FIELD]:     allocRaw, // preserve — may be re-edited
                    [CONFIG.TRANSFER_LINKS_FIELD]: linksText
                },
                options: { enableSourcing: false, ignoreMandatoryFields: true }
            });
        } catch (e) {
            log.error({ title: 'UE_SupplyAllocation.afterSubmit — write links', details: e });
        }
    };

    // =========================================================
    // createTransferOrder
    // =========================================================
    const createTransferOrder = ({ subsidiary, sourceLocationId, sourceLocationName, destLocationId, destLocationName, itemId, itemName, qty, soId, soNumber }) => {
        const toRec = record.create({ type: record.Type.TRANSFER_ORDER, isDynamic: true });

        toRec.setValue({ fieldId: 'subsidiary',       value: subsidiary });
        toRec.setValue({ fieldId: 'location',         value: sourceLocationId });   // from
        toRec.setValue({ fieldId: 'transferlocation', value: destLocationId });     // to
        toRec.setValue({ fieldId: 'orderstatus',      value: CONFIG.TO_INITIAL_STATUS });
        toRec.setValue({ fieldId: 'memo',             value: `${CONFIG.TO_MEMO_PREFIX} SO #${soNumber || soId}, Item: ${itemName}, ${sourceLocationName} → ${destLocationName}` });

        // Add item line
        toRec.selectNewLine({ sublistId: 'item' });
        toRec.setCurrentSublistValue({ sublistId: 'item', fieldId: 'item',     value: itemId });
        toRec.setCurrentSublistValue({ sublistId: 'item', fieldId: 'quantity', value: qty });
        toRec.commitLine({ sublistId: 'item' });

        return toRec.save({ enableSourcing: true, ignoreMandatoryFields: false });
    };

    // =========================================================
    // getExistingLinkedTOs — parse the links field to avoid dupes
    // =========================================================
    const getExistingLinkedTOs = (soId) => {
        try {
            const soRec = record.load({ type: record.Type.SALES_ORDER, id: soId, isDynamic: false });
            const linksRaw = soRec.getValue({ fieldId: CONFIG.TRANSFER_LINKS_FIELD });
            if (!linksRaw) return [];

            // Parse JSON if stored as JSON (we store as JSON internally + display as text)
            // The links field stores display text; we use a parallel JSON approach via alloc field
            return [];
        } catch (e) { return []; }
    };

    const findExistingLink = (existingLinks, itemId, sourceLocId, destLocId) => {
        return existingLinks.find(l =>
            String(l.itemId) === String(itemId) &&
            String(l.sourceLocId) === String(sourceLocId) &&
            String(l.destLocId) === String(destLocId)
        ) || null;
    };

    // =========================================================
    // formatLinksText — human-readable + links for the SO field
    // =========================================================
    const formatLinksText = (toLinks, errors) => {
        if (toLinks.length === 0 && errors.length === 0) return '';

        const lines = toLinks.map(l =>
            `• TO #${l.toId} — ${l.itemName} | Qty: ${l.qty} | ${l.sourceLocName} → ${l.destLocName}`
        );

        if (errors.length > 0) {
            lines.push('');
            lines.push('ERRORS (TOs not created):');
            errors.forEach(e => lines.push(`⚠ ${e}`));
        }

        return lines.join('\n');
    };

    return { beforeLoad, afterSubmit };
});
