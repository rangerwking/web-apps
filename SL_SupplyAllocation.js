/**
 * @NApiVersion 2.1
 * @NScriptType Suitelet
 * @NModuleScope SameAccount
 *
 * File:        SL_SupplyAllocation.js
 * Description: Renders a popup UI that shows each Sales Order line,
 *              the primary (fulfillment) location inventory, and allows
 *              the user to add secondary supply locations + quantities.
 *              On submit, passes data back to the parent SO window via
 *              window.opener.receiveAllocationFromPopup().
 *
 * Deploy on:   New Suitelet deployment, mark "Available Without Login" = No
 *              Set function: onRequest
 */

define(['N/ui/serverWidget', 'N/record', 'N/search', 'N/query', 'N/runtime'], 
    (serverWidget, record, search, query, runtime) => {

    // =========================================================
    // CONFIG
    // =========================================================
    const CONFIG = {
        MAX_SUPPLY_LOCATIONS_PER_LINE: 5,  // max secondary locations per item
    };

    // =========================================================
    // getInventoryByLocation — returns map of locationId -> qty on hand
    // =========================================================
    const getInventoryByLocation = (itemId) => {
        const invMap = {};
        try {
            const results = search.create({
                type: search.Type.INVENTORY_BALANCE,
                filters: [
                    ['item', 'anyof', itemId],
                    'AND', ['quantityavailable', 'greaterthan', 0]
                ],
                columns: [
                    search.createColumn({ name: 'location' }),
                    search.createColumn({ name: 'quantityavailable' }),
                    search.createColumn({ name: 'locationname' })
                ]
            }).run().getRange({ start: 0, end: 200 });

            results.forEach(r => {
                const locId  = r.getValue('location');
                const locNm  = r.getText('location');
                const qty    = parseFloat(r.getValue('quantityavailable') || 0);
                if (locId) invMap[locId] = { name: locNm, qty };
            });
        } catch (e) {
            log.error('getInventoryByLocation', e);
        }
        return invMap;
    };

    // =========================================================
    // getAllLocations — returns all active locations
    // =========================================================
    const getAllLocations = () => {
        const locs = [];
        try {
            search.create({
                type: search.Type.LOCATION,
                filters: [['isinactive', 'is', 'F']],
                columns: [
                    search.createColumn({ name: 'internalid' }),
                    search.createColumn({ name: 'name', sort: search.Sort.ASC })
                ]
            }).run().each(r => {
                locs.push({ id: r.getValue('internalid'), name: r.getValue('name') });
                return true;
            });
        } catch (e) {
            log.error('getAllLocations', e);
        }
        return locs;
    };

    // =========================================================
    // buildLocationOptions — <option> tags for a <select>
    // =========================================================
    const buildLocationOptions = (allLocations, excludeIds = []) => {
        return allLocations
            .filter(l => !excludeIds.includes(String(l.id)))
            .map(l => `<option value="${l.id}">${escHtml(l.name)}</option>`)
            .join('');
    };

    // =========================================================
    // escHtml — basic HTML escaping
    // =========================================================
    const escHtml = (str) => String(str || '').replace(/[&<>"']/g, m => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));

    // =========================================================
    // onRequest
    // =========================================================
    const onRequest = (context) => {
        const { request, response } = context;

        if (request.method === 'GET') {
            renderPopup(request, response);
        }
    };

    // =========================================================
    // renderPopup — builds the HTML page
    // =========================================================
    const renderPopup = (request, response) => {
        let lines         = [];
        let existingAlloc = [];

        try { lines         = JSON.parse(request.parameters.lines        || '[]'); } catch (e) {}
        try { existingAlloc = JSON.parse(request.parameters.existingAlloc || '[]'); } catch (e) {}

        // Build a map of existing alloc by itemId for pre-population
        const existingMap = {};
        existingAlloc.forEach(a => { existingMap[a.itemId] = a.allocations || []; });

        const allLocations = getAllLocations();

        // Gather inventory data for all unique items
        const invByItem = {};
        const uniqueItems = [...new Set(lines.map(l => l.itemId))];
        uniqueItems.forEach(id => { invByItem[id] = getInventoryByLocation(id); });

        // ---- Build HTML ----
        let itemSections = '';

        lines.forEach((line, lineIdx) => {
            const inv           = invByItem[line.itemId] || {};
            const primaryLocId  = String(line.locId || '');
            const primaryLocNm  = line.locName || '(No Location Set)';
            const primaryQtyAv  = inv[primaryLocId] ? inv[primaryLocId].qty : 0;
            const soQty         = parseFloat(line.qty || 0);
            const shortfall     = Math.max(0, soQty - primaryQtyAv);
            const existing      = existingMap[line.itemId] || [];

            // Build inventory summary rows (top 8 locations with qty)
            const invRows = Object.entries(inv)
                .sort((a, b) => b[1].qty - a[1].qty)
                .slice(0, 8)
                .map(([locId, data]) => {
                    const isPrimary = locId === primaryLocId;
                    return `<tr class="${isPrimary ? 'primary-loc' : ''}">
                        <td>${escHtml(data.name)}</td>
                        <td class="qty-cell">${data.qty}</td>
                        ${isPrimary ? '<td class="badge-cell"><span class="primary-badge">PRIMARY</span></td>' : '<td></td>'}
                    </tr>`;
                }).join('');

            // Build existing allocation rows
            let allocRows = '';
            existing.forEach((a, ai) => {
                allocRows += buildAllocRow(lineIdx, ai, allLocations, primaryLocId, a.locationId, a.qty, a.locationName);
            });
            if (existing.length === 0) {
                allocRows = buildAllocRow(lineIdx, 0, allLocations, primaryLocId, '', '', '');
            }

            const shortfallBadge = shortfall > 0
                ? `<span class="shortfall-badge">⚠ Shortfall: ${shortfall} units</span>`
                : `<span class="ok-badge">✓ Sufficient stock</span>`;

            itemSections += `
            <div class="item-card" data-line-index="${lineIdx}" data-item-id="${escHtml(String(line.itemId))}" 
                 data-item-name="${escHtml(line.itemName)}" data-so-qty="${soQty}" 
                 data-primary-loc-id="${escHtml(primaryLocId)}" data-primary-loc-name="${escHtml(primaryLocNm)}">
                <div class="item-header">
                    <div class="item-title">${escHtml(line.itemName)}</div>
                    <div class="item-meta">
                        SO Qty: <strong>${soQty}</strong> &nbsp;|&nbsp; 
                        Primary Location: <strong>${escHtml(primaryLocNm)}</strong> &nbsp;|&nbsp; 
                        Available at Primary: <strong>${primaryQtyAv}</strong>
                        &nbsp; ${shortfallBadge}
                    </div>
                </div>
                <div class="item-body">
                    <div class="inv-panel">
                        <div class="panel-title">Inventory by Location</div>
                        <table class="inv-table">
                            <thead><tr><th>Location</th><th>Available</th><th></th></tr></thead>
                            <tbody>${invRows || '<tr><td colspan="3" style="color:#888">No inventory data found</td></tr>'}</tbody>
                        </table>
                    </div>
                    <div class="alloc-panel">
                        <div class="panel-title">Supply from Additional Locations → <em>${escHtml(primaryLocNm)}</em></div>
                        <div class="alloc-instructions">Select source locations to transfer stock to <strong>${escHtml(primaryLocNm)}</strong> before fulfillment.</div>
                        <table class="alloc-table" id="alloc-table-${lineIdx}">
                            <thead><tr><th>Source Location</th><th>Transfer Qty</th><th>Avail.</th><th></th></tr></thead>
                            <tbody id="alloc-tbody-${lineIdx}">
                                ${allocRows}
                            </tbody>
                        </table>
                        <button type="button" class="btn-add-loc" onclick="addAllocRow(${lineIdx})">+ Add Location</button>
                    </div>
                </div>
            </div>`;
        });

        // Serialize locations for JS
        const locationsJson = JSON.stringify(allLocations.map(l => ({ id: l.id, name: l.name })));

        const html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Manage Supply Locations</title>
    <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-size: 13px; background: #f4f5f7; color: #172b4d; }
        .page-header { background: #0052cc; color: #fff; padding: 14px 20px; display: flex; align-items: center; justify-content: space-between; }
        .page-header h1 { font-size: 16px; font-weight: 600; }
        .page-header .subtitle { font-size: 12px; opacity: .8; margin-top: 2px; }
        .content { padding: 16px; max-width: 100%; }
        .item-card { background: #fff; border: 1px solid #dfe1e6; border-radius: 6px; margin-bottom: 16px; overflow: hidden; }
        .item-header { background: #f7f8fc; padding: 12px 16px; border-bottom: 1px solid #dfe1e6; }
        .item-title { font-size: 14px; font-weight: 600; color: #172b4d; margin-bottom: 4px; }
        .item-meta { font-size: 12px; color: #5e6c84; }
        .item-body { display: flex; gap: 0; }
        .inv-panel { width: 38%; border-right: 1px solid #dfe1e6; padding: 14px; }
        .alloc-panel { flex: 1; padding: 14px; }
        .panel-title { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .5px; color: #5e6c84; margin-bottom: 10px; }
        .alloc-instructions { font-size: 12px; color: #5e6c84; margin-bottom: 10px; font-style: italic; }
        .inv-table, .alloc-table { width: 100%; border-collapse: collapse; font-size: 12px; }
        .inv-table th, .alloc-table th { text-align: left; padding: 5px 8px; background: #f4f5f7; border-bottom: 1px solid #dfe1e6; font-weight: 600; color: #5e6c84; font-size: 11px; }
        .inv-table td, .alloc-table td { padding: 5px 8px; border-bottom: 1px solid #f4f5f7; }
        .inv-table tr.primary-loc td { background: #e6f0ff; font-weight: 600; }
        .qty-cell { text-align: right; font-variant-numeric: tabular-nums; }
        .badge-cell { text-align: center; }
        .primary-badge { background: #0052cc; color: #fff; border-radius: 3px; padding: 1px 5px; font-size: 10px; font-weight: 700; }
        .shortfall-badge { background: #ffebe6; color: #bf2600; border-radius: 3px; padding: 2px 8px; font-size: 11px; font-weight: 600; }
        .ok-badge { background: #e3fcef; color: #006644; border-radius: 3px; padding: 2px 8px; font-size: 11px; font-weight: 600; }
        .alloc-table select { width: 100%; padding: 4px 6px; border: 1px solid #dfe1e6; border-radius: 4px; font-size: 12px; }
        .alloc-table input[type=number] { width: 80px; padding: 4px 6px; border: 1px solid #dfe1e6; border-radius: 4px; font-size: 12px; text-align: right; }
        .avail-display { font-size: 12px; color: #5e6c84; min-width: 40px; text-align: right; }
        .btn-remove { background: none; border: none; color: #bf2600; cursor: pointer; font-size: 16px; padding: 0 4px; }
        .btn-add-loc { margin-top: 10px; background: none; border: 1px dashed #0052cc; color: #0052cc; border-radius: 4px; padding: 5px 14px; cursor: pointer; font-size: 12px; font-weight: 600; }
        .btn-add-loc:hover { background: #e6f0ff; }
        .footer { position: sticky; bottom: 0; background: #fff; border-top: 2px solid #dfe1e6; padding: 12px 20px; display: flex; justify-content: flex-end; gap: 10px; }
        .btn-primary { background: #0052cc; color: #fff; border: none; border-radius: 4px; padding: 8px 20px; font-size: 13px; font-weight: 600; cursor: pointer; }
        .btn-primary:hover { background: #0065ff; }
        .btn-secondary { background: #fff; color: #172b4d; border: 1px solid #dfe1e6; border-radius: 4px; padding: 8px 16px; font-size: 13px; cursor: pointer; }
        .btn-secondary:hover { background: #f4f5f7; }
        .error-msg { color: #bf2600; font-size: 12px; margin-top: 6px; display: none; }
    </style>
</head>
<body>
    <div class="page-header">
        <div>
            <h1>Manage Supply Locations</h1>
            <div class="subtitle">Select additional source locations to transfer stock to the primary fulfillment location</div>
        </div>
    </div>

    <div class="content">
        ${itemSections}
    </div>

    <div class="footer">
        <button type="button" class="btn-secondary" onclick="window.close()">Cancel</button>
        <button type="button" class="btn-primary" onclick="saveAllocations()">Save Allocations &amp; Close</button>
    </div>

    <script>
    const ALL_LOCATIONS = ${locationsJson};
    const INV_DATA = ${JSON.stringify(Object.fromEntries(uniqueItems.map(id => [id, invByItem[id] || {}])))};

    let rowCounters = {};

    function getInvForItem(itemId) {
        return INV_DATA[itemId] || {};
    }

    function buildSelectOptions(excludeLocId) {
        return ALL_LOCATIONS
            .filter(l => String(l.id) !== String(excludeLocId))
            .map(l => '<option value="' + l.id + '">' + escHtml(l.name) + '</option>')
            .join('');
    }

    function escHtml(s) {
        return String(s||'').replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
    }

    function addAllocRow(lineIdx, locId, qty, locName) {
        const card = document.querySelector('[data-line-index="' + lineIdx + '"]');
        const primaryLocId = card.dataset.primaryLocId;
        const itemId = card.dataset.itemId;
        const tbody = document.getElementById('alloc-tbody-' + lineIdx);
        const existingRows = tbody.querySelectorAll('tr').length;

        if (existingRows >= ${CONFIG.MAX_SUPPLY_LOCATIONS_PER_LINE}) {
            alert('Maximum of ${CONFIG.MAX_SUPPLY_LOCATIONS_PER_LINE} supply locations allowed per item.');
            return;
        }

        if (!rowCounters[lineIdx]) rowCounters[lineIdx] = 0;
        const rowIdx = rowCounters[lineIdx]++;

        const inv = getInvForItem(itemId);
        const selectedLocId = locId || '';
        const selectedQty   = qty || '';
        const availQty      = selectedLocId && inv[selectedLocId] ? inv[selectedLocId].qty : '—';

        const options = buildSelectOptions(primaryLocId);
        const row = document.createElement('tr');
        row.dataset.rowIdx = rowIdx;
        row.innerHTML = 
            '<td><select onchange="onLocChange(this, ' + lineIdx + ', ' + rowIdx + ')">' +
                '<option value="">— Select Location —</option>' + options +
            '</select></td>' +
            '<td><input type="number" min="0.01" step="any" value="' + escHtml(String(selectedQty)) + '" ' +
                'onchange="validateQty(this, ' + lineIdx + ')" /></td>' +
            '<td><span class="avail-display" id="avail-' + lineIdx + '-' + rowIdx + '">' + availQty + '</span></td>' +
            '<td><button class="btn-remove" onclick="removeRow(this)" title="Remove">✕</button></td>';

        // Pre-select location if provided
        if (selectedLocId) {
            const sel = row.querySelector('select');
            const opt = sel.querySelector('option[value="' + selectedLocId + '"]');
            if (opt) opt.selected = true;
        }

        tbody.appendChild(row);
    }

    function onLocChange(selectEl, lineIdx, rowIdx) {
        const locId = selectEl.value;
        const card = document.querySelector('[data-line-index="' + lineIdx + '"]');
        const itemId = card.dataset.itemId;
        const inv = getInvForItem(itemId);
        const availEl = document.getElementById('avail-' + lineIdx + '-' + rowIdx);
        if (availEl) {
            availEl.textContent = (locId && inv[locId]) ? inv[locId].qty : '—';
        }
    }

    function validateQty(input, lineIdx) {
        const card = document.querySelector('[data-line-index="' + lineIdx + '"]');
        const soQty = parseFloat(card.dataset.soQty || 0);
        const tbody = document.getElementById('alloc-tbody-' + lineIdx);
        let totalAlloc = 0;
        tbody.querySelectorAll('input[type=number]').forEach(inp => {
            totalAlloc += parseFloat(inp.value || 0);
        });
        if (totalAlloc > soQty) {
            input.style.borderColor = '#bf2600';
            input.title = 'Total allocated (' + totalAlloc + ') exceeds SO qty (' + soQty + ')';
        } else {
            input.style.borderColor = '';
            input.title = '';
        }
    }

    function removeRow(btn) {
        btn.closest('tr').remove();
    }

    function saveAllocations() {
        const cards = document.querySelectorAll('.item-card');
        const allocData = [];
        let hasError = false;

        cards.forEach(card => {
            const lineIndex    = parseInt(card.dataset.lineIndex);
            const itemId       = card.dataset.itemId;
            const itemName     = card.dataset.itemName;
            const soQty        = parseFloat(card.dataset.soQty || 0);
            const primaryLocId = card.dataset.primaryLocId;
            const primaryLocNm = card.dataset.primaryLocName;
            const tbody        = document.getElementById('alloc-tbody-' + lineIndex);
            const rows         = tbody.querySelectorAll('tr');

            const allocations = [];
            let totalAllocQty = 0;

            rows.forEach(row => {
                const sel = row.querySelector('select');
                const inp = row.querySelector('input[type=number]');
                if (!sel || !inp) return;

                const locId = sel.value;
                const qty   = parseFloat(inp.value || 0);
                if (!locId && !qty) return; // empty row

                if (!locId) { hasError = true; alert('Please select a location for all allocation rows on item "' + itemName + '".'); return; }
                if (qty <= 0) { hasError = true; alert('Please enter a valid quantity for all allocation rows on item "' + itemName + '".'); return; }

                const locName = sel.options[sel.selectedIndex].text;
                allocations.push({ locationId: locId, locationName: locName, qty });
                totalAllocQty += qty;
            });

            if (hasError) return;

            if (totalAllocQty > soQty) {
                hasError = true;
                alert('Total allocated quantity (' + totalAllocQty + ') for "' + itemName + '" exceeds SO quantity (' + soQty + ').');
                return;
            }

            if (allocations.length > 0) {
                allocData.push({
                    lineIndex, itemId, itemName, qty: soQty,
                    primaryLocationId:   primaryLocId,
                    primaryLocationName: primaryLocNm,
                    allocations
                });
            }
        });

        if (hasError) return;

        try {
            if (window.opener && window.opener.receiveAllocationFromPopup) {
                window.opener.receiveAllocationFromPopup(allocData);
                window.close();
            } else {
                alert('Unable to communicate with the Sales Order. Please close this window and try again.');
            }
        } catch (e) {
            alert('Error saving allocations: ' + e.message);
        }
    }
    </script>
</body>
</html>`;

        response.write(html);
    };

    // Helper to build a pre-populated allocation row (server-side for existing data)
    const buildAllocRow = (lineIdx, rowIdx, allLocations, primaryLocId, selectedLocId, selectedQty, selectedLocName) => {
        const options = allLocations
            .filter(l => String(l.id) !== String(primaryLocId))
            .map(l => `<option value="${escHtml(String(l.id))}" ${String(l.id) === String(selectedLocId) ? 'selected' : ''}>${escHtml(l.name)}</option>`)
            .join('');

        return `<tr data-row-idx="${rowIdx}">
            <td>
                <select onchange="onLocChange(this, ${lineIdx}, ${rowIdx})">
                    <option value="">— Select Location —</option>
                    ${options}
                </select>
            </td>
            <td><input type="number" min="0.01" step="any" value="${escHtml(String(selectedQty || ''))}" 
                       onchange="validateQty(this, ${lineIdx})" /></td>
            <td><span class="avail-display" id="avail-${lineIdx}-${rowIdx}">—</span></td>
            <td><button class="btn-remove" onclick="removeRow(this)" title="Remove">✕</button></td>
        </tr>`;
    };

    return { onRequest };
});
