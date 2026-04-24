/**
 * @NApiVersion 2.1
 * @NScriptType ClientScript
 * @NModuleScope SameAccount
 *
 * File:        CS_SupplyAllocation.js
 * Description: Adds "Manage Supply Locations" button to Sales Order.
 *              Opens the Supply Allocation Suitelet as a popup.
 *              Receives allocation data back from popup and stores it
 *              in a hidden body field for the User Event to process on save.
 *
 * Deploy on:   Sales Order (Client Script deployment)
 */

define(['N/currentRecord', 'N/ui/dialog', 'N/url'], (currentRecord, dialog, url) => {

    // =========================================================
    // CONFIG — update if your field IDs differ
    // =========================================================
    const CONFIG = {
        ALLOC_DATA_FIELD:     'custbody_supply_alloc_data',      // hidden JSON storage
        TRANSFER_LINKS_FIELD: 'custbody_supply_transfer_orders', // visible TO links
        SUITELET_SCRIPT_ID:   'customscript_sl_supply_allocation',
        SUITELET_DEPLOY_ID:   'customdeploy_sl_supply_allocation',
    };

    // =========================================================
    // pageInit — add the button
    // =========================================================
    const pageInit = (context) => {
        // Only show button in create/edit mode
        if (!['create', 'edit', 'copy'].includes(context.mode)) return;

        try {
            const form = context.currentRecord;
            // Button is added via the User Event beforeLoad — see UE script.
            // The client script exposes the click handler here.
        } catch (e) {
            console.error('CS_SupplyAllocation pageInit error:', e);
        }
    };

    // =========================================================
    // openSupplyAllocationPopup — called by the button
    // =========================================================
    const openSupplyAllocationPopup = () => {
        const rec = currentRecord.get();

        // Build line data to pass to the suitelet
        const lines = [];
        const lineCount = rec.getLineCount({ sublistId: 'item' });

        for (let i = 0; i < lineCount; i++) {
            const itemId   = rec.getSublistValue({ sublistId: 'item', fieldId: 'item',     line: i });
            const itemName = rec.getSublistText({  sublistId: 'item', fieldId: 'item',     line: i });
            const qty      = rec.getSublistValue({ sublistId: 'item', fieldId: 'quantity', line: i });
            const locId    = rec.getSublistValue({ sublistId: 'item', fieldId: 'location', line: i });
            const locName  = rec.getSublistText({  sublistId: 'item', fieldId: 'location', line: i });

            if (itemId) {
                lines.push({ lineIndex: i, itemId, itemName, qty: qty || 0, locId, locName });
            }
        }

        if (lines.length === 0) {
            dialog.alert({ title: 'No Items', message: 'Please add items to the Sales Order before managing supply locations.' });
            return;
        }

        // Preserve any existing allocation so the popup can pre-populate
        const existingAlloc = rec.getValue({ fieldId: CONFIG.ALLOC_DATA_FIELD }) || '[]';

        // Build suitelet URL
        const suiteletUrl = url.resolveScript({
            scriptId:    CONFIG.SUITELET_SCRIPT_ID,
            deploymentId: CONFIG.SUITELET_DEPLOY_ID,
            params: {
                lines:          JSON.stringify(lines),
                existingAlloc:  existingAlloc,
            }
        });

        // Open as popup — NetSuite native popup
        window.open(
            suiteletUrl,
            'supplyAllocationPopup',
            'width=900,height=650,scrollbars=yes,resizable=yes'
        );
    };

    // =========================================================
    // receiveAllocationData — called by the popup when user saves
    // Called via: window.opener.receiveAllocationFromPopup(data)
    // =========================================================
    window.receiveAllocationFromPopup = (allocData) => {
        try {
            const rec = currentRecord.get();
            rec.setValue({
                fieldId: CONFIG.ALLOC_DATA_FIELD,
                value:   JSON.stringify(allocData),
                ignoreFieldChange: true
            });

            // Show a summary to the user
            const totalAllocations = allocData.reduce((sum, a) => sum + a.allocations.length, 0);
            if (totalAllocations > 0) {
                dialog.alert({
                    title:   'Supply Locations Saved',
                    message: `${totalAllocations} supply allocation(s) recorded across ${allocData.length} item(s). Transfer Orders will be created automatically when you save this Sales Order.`
                });
            } else {
                dialog.alert({
                    title:   'Allocations Cleared',
                    message: 'All supply allocations have been removed.'
                });
            }
        } catch (e) {
            console.error('receiveAllocationFromPopup error:', e);
            dialog.alert({ title: 'Error', message: 'Failed to save allocation data: ' + e.message });
        }
    };

    // =========================================================
    // saveRecord — validate allocations before save
    // =========================================================
    const saveRecord = (context) => {
        const rec = context.currentRecord;
        const allocRaw = rec.getValue({ fieldId: CONFIG.ALLOC_DATA_FIELD });

        if (!allocRaw) return true;

        try {
            const alloc = JSON.parse(allocRaw);
            for (const item of alloc) {
                let totalAllocQty = 0;
                for (const a of item.allocations) {
                    if (!a.locationId || !a.qty || a.qty <= 0) {
                        alert(`Invalid allocation for item "${item.itemName}": each allocation must have a location and a positive quantity.`);
                        return false;
                    }
                    totalAllocQty += parseFloat(a.qty);
                }
                if (totalAllocQty > item.qty) {
                    alert(`Allocation quantity (${totalAllocQty}) for item "${item.itemName}" exceeds the Sales Order quantity (${item.qty}).`);
                    return false;
                }
            }
        } catch (e) {
            // Malformed JSON — clear it and let save proceed
            rec.setValue({ fieldId: CONFIG.ALLOC_DATA_FIELD, value: '', ignoreFieldChange: true });
        }

        return true;
    };

    return { pageInit, saveRecord, openSupplyAllocationPopup };
});
