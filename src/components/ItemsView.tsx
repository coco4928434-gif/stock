import { ChangeEvent, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { api, extractErrorMessage } from "../api";
import { getT, UNIT_OPTIONS } from "../i18n";
import type { Lang, ProductDto } from "../types";
import { ConfirmModal } from "./ConfirmModal";
import { ProductThumb } from "./ProductThumb";

interface ItemsViewProps {
  items: ProductDto[];
  activeCount: number;
  maxLimit: number;
  lang: Lang;
  onInspectProduct: (item: ProductDto) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, type?: "success" | "error") => void;
}

const PAGE_SIZE_OPTIONS = [10, 20, 30, 50] as const;
const DEFAULT_PAGE_SIZE = 10;

export function ItemsView({
  items,
  activeCount,
  maxLimit,
  lang,
  onInspectProduct,
  onRefresh,
  onToast,
}: ItemsViewProps) {
  const t = getT(lang);
  const isEn = lang === "en";

  const [addPanelOpen, setAddPanelOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [unitSelect, setUnitSelect] = useState("ชิ้น");
  const [customUnit, setCustomUnit] = useState("");
  const [minQtyInput, setMinQtyInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [imageBytes, setImageBytes] = useState<number[] | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [imageMeta, setImageMeta] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Edit Modal state
  const [editingItem, setEditingItem] = useState<ProductDto | null>(null);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editUnitSelect, setEditUnitSelect] = useState("ชิ้น");
  const [editCustomUnit, setEditCustomUnit] = useState("");
  const [editMinQty, setEditMinQty] = useState("5");
  const [editImageBytes, setEditImageBytes] = useState<number[] | null>(null);
  const [editPreviewUrl, setEditPreviewUrl] = useState<string | null>(null);
  const [editImageMeta, setEditImageMeta] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const editFileInputRef = useRef<HTMLInputElement | null>(null);

  // Delete ConfirmModal state
  const [deletingTarget, setDeletingTarget] = useState<ProductDto | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const isAtLimit = activeCount >= maxLimit;

  // Close Edit Modal on Escape
  useEffect(() => {
    if (!editingItem) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !savingEdit) {
        setEditingItem(null);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [editingItem, savingEdit]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.item_code.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
    );
  }, [items, search]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const pagedItems = useMemo(
    () => filteredItems.slice(startIndex, startIndex + pageSize),
    [filteredItems, startIndex, pageSize]
  );

  async function readImageFile(
    e: ChangeEvent<HTMLInputElement>,
    onLoaded: (bytes: number[] | null, dataUrl: string | null, meta: string) => void
  ) {
    const file = e.target.files?.[0];
    if (!file) {
      onLoaded(null, null, "");
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      const bytes = Array.from(new Uint8Array(buffer));
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === "string" ? reader.result : null;
        onLoaded(
          bytes,
          result,
          `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`
        );
      };
      reader.readAsDataURL(file);
    } catch {
      onToast(isEn ? "Cannot read selected image" : "ไม่สามารถอ่านไฟล์รูปภาพที่เลือกได้", "error");
    }
  }

  function clearAddPhoto() {
    setImageBytes(null);
    setPreviewUrl(null);
    setImageMeta("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function clearEditPhoto() {
    setEditImageBytes(null);
    setEditPreviewUrl(null);
    setEditImageMeta("");
    if (editFileInputRef.current) editFileInputRef.current.value = "";
  }

  async function handleAddSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    if (isAtLimit) {
      onToast(
        isEn
          ? `Limit reached (${maxLimit} items)`
          : `ไม่สามารถเพิ่มได้: มีครบขีดจำกัด ${maxLimit.toLocaleString()} รายการแล้ว`,
        "error"
      );
      return;
    }
    if (!name.trim()) return;

    const resolvedUnit =
      unitSelect === "__custom__" ? customUnit.trim() || "ชิ้น" : unitSelect;
    const parsedMin = Number.parseInt(minQtyInput, 10);
    const minQty = Number.isInteger(parsedMin) && parsedMin >= 1 ? parsedMin : 5;

    setSubmitting(true);
    try {
      const created = await api.addProduct(
        "",
        name.trim(),
        description.trim(),
        resolvedUnit,
        minQty,
        imageBytes
      );
      setName("");
      setDescription("");
      setUnitSelect("ชิ้น");
      setCustomUnit("");
      setMinQtyInput("");
      clearAddPhoto();
      await onRefresh();
      onToast(
        isEn
          ? `Added "${created.name}" (${created.unit}) successfully`
          : `เพิ่มของใช้ "${created.name}" (หน่วย: ${created.unit}) เรียบร้อยแล้ว`
      );
    } catch (err) {
      onToast(extractErrorMessage(err, lang), "error");
    } finally {
      setSubmitting(false);
    }
  }

  function openEditModal(item: ProductDto) {
    setEditingItem(item);
    setEditName(item.name);
    setEditDesc(item.description);
    const knownUnit = UNIT_OPTIONS.some((opt) => opt.value === item.unit);
    if (knownUnit) {
      setEditUnitSelect(item.unit);
      setEditCustomUnit("");
    } else {
      setEditUnitSelect("__custom__");
      setEditCustomUnit(item.unit);
    }
    setEditMinQty(String(item.min_qty));
    setEditImageBytes(null);
    setEditPreviewUrl(null);
    setEditImageMeta("");
  }

  async function handleSaveEdit(e: FormEvent) {
    e.preventDefault();
    if (!editingItem || !editName.trim() || savingEdit) return;
    const resolvedEditUnit =
      editUnitSelect === "__custom__" ? editCustomUnit.trim() || "ชิ้น" : editUnitSelect;
    const parsedMin = Number.parseInt(editMinQty, 10);
    const minQty = Number.isInteger(parsedMin) && parsedMin >= 1 ? parsedMin : 5;

    setSavingEdit(true);
    try {
      const updated = await api.editProduct(
        editingItem.id,
        editingItem.item_code,
        editName.trim(),
        editDesc.trim(),
        resolvedEditUnit,
        minQty,
        editImageBytes
      );
      setEditingItem(null);
      await onRefresh();
      onToast(
        isEn
          ? `Updated "${updated.name}" successfully`
          : `อัปเดตข้อมูล "${updated.name}" เรียบร้อยแล้ว`
      );
    } catch (err) {
      onToast(extractErrorMessage(err, lang), "error");
    } finally {
      setSavingEdit(false);
    }
  }

  function requestDelete(item: ProductDto) {
    if (item.quantity > 0) {
      onToast(
        isEn
          ? `Cannot delete "${item.name}": ${item.quantity} ${item.unit} still in stock`
          : `ไม่สามารถลบ "${item.name}" ได้ เนื่องจากยังมีสต็อกคงเหลือ ${item.quantity} ${item.unit} (กรุณาตัดของออกให้เหลือ 0 ก่อน)`,
        "error"
      );
      return;
    }
    setDeletingTarget(item);
  }

  async function confirmDelete() {
    if (!deletingTarget || deletingBusy) return;
    const target = deletingTarget;
    setDeletingBusy(true);
    try {
      await api.deleteProduct(target.id);
      setDeletingTarget(null);
      await onRefresh();
      onToast(
        isEn
          ? `Deleted "${target.name}" and logged`
          : `ลบของใช้ "${target.name}" และคืนโควตาเรียบร้อยแล้ว`
      );
    } catch (err) {
      onToast(extractErrorMessage(err, lang), "error");
    } finally {
      setDeletingBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-6">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {/* Add Item Form (collapsed by default, expands from left on click) */}
        {addPanelOpen && (
          <form
            onSubmit={handleAddSubmit}
            className="bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card p-5 flex flex-col gap-4"
          >
            <div className="flex items-center justify-between gap-2 border-b border-light-outline-variant pb-3">
              <h2 className="font-headline text-headline-sm text-light-on-surface">
                {t.addItemTitle}
              </h2>
              <div className="flex items-center gap-1.5">
                <span
                  className={`font-mono text-mono-md px-2 py-0.5 rounded-md tabular-nums ${
                    isAtLimit
                      ? "bg-light-error-container text-light-on-error-container"
                      : "bg-light-surface-variant text-light-primary"
                  }`}
                >
                  {activeCount.toLocaleString()} / {maxLimit.toLocaleString()}
                </span>
                <button
                  type="button"
                  onClick={() => setAddPanelOpen(false)}
                  title={isEn ? "Collapse panel" : "พับเก็บฟอร์ม"}
                  aria-label={isEn ? "Collapse panel" : "พับเก็บฟอร์ม"}
                  className="p-1 rounded-lg text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface-container-low transition-colors duration-state-change"
                >
                  <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
                    chevron_left
                  </span>
                </button>
              </div>
            </div>

          <label className="flex flex-col gap-1.5">
            <span className="font-label text-label-lg text-light-on-surface">
              {t.itemNameLabel}
            </span>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t.itemNamePh}
              className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface placeholder:text-light-outline focus:border-light-primary focus:ring-1 focus:ring-light-primary"
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="font-label text-label-lg text-light-on-surface">
              {t.itemDescLabel}
            </span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t.itemDescPh}
              className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface placeholder:text-light-outline focus:border-light-primary focus:ring-1 focus:ring-light-primary"
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="item-unit-select" className="font-label text-label-lg text-light-on-surface">
              {t.itemUnitLabel}
            </label>
            <select
              id="item-unit-select"
              value={unitSelect}
              onChange={(e) => setUnitSelect(e.target.value)}
              className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 text-body-md text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
            >
              {UNIT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {isEn ? opt.labelEn : opt.labelTh}
                </option>
              ))}
              <option value="__custom__">{t.itemUnitCustomOpt}</option>
            </select>
            {unitSelect === "__custom__" && (
              <input
                type="text"
                value={customUnit}
                onChange={(e) => setCustomUnit(e.target.value)}
                placeholder={t.itemUnitPh}
                className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3.5 py-2 text-body-md text-light-on-surface placeholder:text-light-outline focus:border-light-primary focus:ring-1 focus:ring-light-primary"
              />
            )}
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="font-label text-label-lg text-light-on-surface">
              {t.itemMinLabel}
            </span>
            <input
              type="number"
              min={1}
              step={1}
              value={minQtyInput}
              onChange={(e) => setMinQtyInput(e.target.value)}
              placeholder={t.itemMinPh}
              className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3.5 py-2.5 font-mono text-mono-md text-light-on-surface placeholder:text-light-outline focus:border-light-primary focus:ring-1 focus:ring-light-primary"
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <span className="font-label text-label-lg text-light-on-surface">
              {t.itemImageLabel}
            </span>
            <input
              ref={fileInputRef}
              type="file"
              accept=".jpg,.jpeg,.png,.webp,.bmp,.gif,image/*"
              onChange={(e) =>
                readImageFile(e, (bytes, url, meta) => {
                  setImageBytes(bytes);
                  setPreviewUrl(url);
                  setImageMeta(meta);
                })
              }
              className="w-full text-body-sm text-light-on-surface-variant file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border file:border-light-outline-variant file:bg-light-surface-container-low file:text-light-on-surface file:font-label file:text-label-sm hover:file:bg-light-surface-container"
            />
            <p className="text-body-sm text-light-on-surface-variant">{t.itemImageHint}</p>
            {previewUrl && (
              <div className="mt-1 p-2 rounded-lg border border-light-outline-variant bg-light-surface-container-low flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src={previewUrl}
                    alt="Preview"
                    className="w-14 h-14 object-cover rounded-lg border border-light-outline-variant shrink-0"
                  />
                  <div className="font-mono text-mono-sm text-light-on-surface-variant break-all">
                    {imageMeta}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={clearAddPhoto}
                  className="shrink-0 px-2.5 py-1 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest hover:bg-light-error-container text-light-error font-label text-label-sm"
                >
                  {isEn ? "Clear" : "ล้างรูป"}
                </button>
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={isAtLimit || submitting}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-all duration-state-change active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <span className="material-symbols-outlined text-headline-sm" aria-hidden="true">
              add_circle
            </span>
            <span>
              {isAtLimit
                ? isEn
                  ? `Limit ${maxLimit} reached`
                  : `ครบขีดจำกัด ${maxLimit.toLocaleString()} รายการแล้ว`
                : submitting
                  ? isEn
                    ? "Saving..."
                    : "กำลังบันทึก..."
                  : t.addItemBtn}
            </span>
          </button>
        </form>
        )}

        {/* Existing Items Table */}
        <div
          className={`${
            addPanelOpen ? "lg:col-span-2" : "lg:col-span-3"
          } bg-light-surface-container-lowest border border-light-outline-variant rounded-xl mac-card overflow-hidden`}
        >
          <div className="px-5 py-4 border-b border-light-outline-variant flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="font-headline text-headline-sm text-light-on-surface">
                  {t.existingItemsTitle}
                </h2>
                <span
                  className={`font-mono text-mono-sm px-2 py-0.5 rounded-md tabular-nums ${
                    isAtLimit
                      ? "bg-light-error-container text-light-on-error-container"
                      : "bg-light-surface-variant text-light-primary"
                  }`}
                >
                  {activeCount.toLocaleString()} / {maxLimit.toLocaleString()}
                </span>
              </div>
              <span className="text-body-sm text-light-on-surface-variant">
                {t.autoLogNote}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
              <label className="inline-flex items-center gap-1.5 text-body-sm text-light-on-surface-variant shrink-0">
                <span>{isEn ? "Show" : "แสดง"}</span>
                <select
                  aria-label={isEn ? "Items per page" : "จำนวนรายการต่อหน้า"}
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="rounded-lg border border-light-outline-variant bg-light-surface-container-low px-2.5 py-1.5 font-mono text-mono-sm text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
                >
                  {PAGE_SIZE_OPTIONS.map((size) => (
                    <option key={size} value={size}>
                      {size} {isEn ? "/ page" : "รายการ/หน้า"}
                    </option>
                  ))}
                </select>
              </label>
              <div className="relative flex-1 sm:w-64">
                <span
                  className="material-symbols-outlined text-headline-sm text-light-outline absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                >
                  search
                </span>
                <input
                  type="search"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder={t.searchItemsPh}
                  className="w-full rounded-lg border border-light-outline-variant bg-light-surface-container-low pl-9 pr-3 py-1.5 text-body-sm text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
                />
              </div>
              <button
                type="button"
                onClick={() => setAddPanelOpen((v) => !v)}
                className={`shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg font-label text-label-sm transition-all duration-state-change active:scale-[0.98] ${
                  addPanelOpen
                    ? "border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface"
                    : "bg-light-primary text-light-on-primary hover:bg-light-primary-container"
                }`}
              >
                <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                  {addPanelOpen ? "chevron_left" : "add_circle"}
                </span>
                <span>
                  {addPanelOpen
                    ? isEn
                      ? "Hide Form"
                      : "ซ่อนฟอร์ม"
                    : t.addItemTitle}
                </span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-light-surface-container-low border-b border-light-outline-variant">
                <tr>
                  <th className="px-4 py-3 font-label text-label-sm text-light-on-surface-variant">
                    {t.thPhoto}
                  </th>
                  <th className="px-4 py-3 font-label text-label-sm text-light-on-surface-variant">
                    {t.thItemName}
                  </th>
                  <th className="px-4 py-3 font-label text-label-sm text-light-on-surface-variant">
                    {isEn ? "Unit & Alert" : "หน่วยนับ / เกณฑ์เตือน"}
                  </th>
                  <th className="px-4 py-3 font-label text-label-sm text-light-on-surface-variant text-right">
                    {t.thManage}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant">
                {filteredItems.length === 0 ? (
                  <tr>
                    <td
                      colSpan={4}
                      className="px-4 py-10 text-center text-body-md text-light-on-surface-variant"
                    >
                      {items.length === 0
                        ? isEn
                          ? 'No supplies yet. Click "Add New Supply" above to add your first item.'
                          : 'ยังไม่มีรายการของใช้ กดปุ่ม "เพิ่มของใช้ใหม่" ด้านบนเพื่อเพิ่มรายการแรก'
                        : isEn
                          ? "No matching items"
                          : "ไม่พบรายการที่ตรงกับคำค้นหา"}
                    </td>
                  </tr>
                ) : (
                  pagedItems.map((item) => (
                    <tr key={item.id} className="hover:bg-light-surface-container-low">
                      <td className="px-4 py-3">
                        <ProductThumb
                          src={item.image_data_url}
                          alt={item.name}
                          sizeClass="w-11 h-11"
                          title={isEn ? "View details" : "คลิกดูรูปใหญ่และรายละเอียด"}
                          onClick={() => onInspectProduct(item)}
                        />
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-body-md text-light-on-surface">
                          {item.name}
                        </div>
                        {item.description && (
                          <div className="text-body-sm text-light-on-surface-variant">
                            {item.description}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-mono-sm text-light-on-surface-variant whitespace-nowrap">
                        <span className="text-light-on-surface font-medium">{item.unit}</span>
                        {" · "}
                        {isEn ? `Alert < ${item.min_qty}` : `เตือน < ${item.min_qty}`}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(item)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-light-on-surface font-label text-label-sm transition-colors duration-state-change"
                          >
                            <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                              edit
                            </span>
                            <span>{t.dynEdit}</span>
                          </button>
                          <button
                            type="button"
                            title={
                              item.quantity > 0
                                ? isEn
                                  ? `Cannot delete: ${item.quantity} ${item.unit} still in stock (must be 0)`
                                  : `ไม่สามารถลบได้: ยังมีคงเหลือ ${item.quantity} ${item.unit} (ต้องตัดของให้เหลือ 0 ก่อน)`
                                : ""
                            }
                            onClick={() => requestDelete(item)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-label text-label-sm transition-colors duration-state-change ${
                              item.quantity > 0
                                ? "border-light-outline-variant text-light-outline opacity-65 hover:bg-light-surface-container"
                                : "border-light-outline-variant text-light-error hover:bg-light-error-container"
                            }`}
                          >
                            <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                              delete
                            </span>
                            <span>{t.dynDelete}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="px-5 py-3.5 border-t border-light-outline-variant flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              {filteredItems.length > 0 && (
                <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
                  {isEn
                    ? `${startIndex + 1}–${Math.min(startIndex + pageSize, filteredItems.length)} of ${filteredItems.length.toLocaleString()}`
                    : `${startIndex + 1}–${Math.min(startIndex + pageSize, filteredItems.length)} จาก ${filteredItems.length.toLocaleString()} รายการ`}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest hover:bg-light-surface-container-low text-light-on-surface font-label text-label-sm transition-colors duration-state-change disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                  chevron_left
                </span>
                <span>{t.prevPage}</span>
              </button>
              <span className="font-mono text-mono-sm px-3 py-1.5 rounded-lg bg-light-surface-container text-light-on-surface tabular-nums">
                {t.dynPage} {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-sm transition-colors duration-state-change disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <span>{t.nextPage}</span>
                <span className="material-symbols-outlined text-label-lg" aria-hidden="true">
                  chevron_right
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Edit Item Modal */}
      {editingItem && (
        <div className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            role="dialog"
            aria-modal="true"
            onSubmit={handleSaveEdit}
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-light-surface-container-lowest border border-light-outline-variant rounded-2xl shadow-mac-sheet p-6 flex flex-col gap-4"
          >
            <div className="flex items-center justify-between border-b border-light-outline-variant pb-3">
              <h3 className="font-headline text-headline-md text-light-on-surface">
                {isEn ? `Edit Item: ${editingItem.name}` : `แก้ไขของใช้: ${editingItem.name}`}
              </h3>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="p-1.5 rounded-lg text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface-container-low transition-colors duration-state-change"
                aria-label={isEn ? "Close" : "ปิด"}
              >
                <span className="material-symbols-outlined text-headline-md" aria-hidden="true">
                  close
                </span>
              </button>
            </div>

            <label className="flex flex-col gap-1">
              <span className="font-label text-label-sm text-light-on-surface">
                {t.itemNameLabel}
              </span>
              <input
                type="text"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3 py-2 text-body-md text-light-on-surface"
              />
            </label>

            <div className="flex flex-col gap-1">
              <label htmlFor="edit-item-unit-select" className="font-label text-label-sm text-light-on-surface">
                {t.itemUnitLabel}
              </label>
              <select
                id="edit-item-unit-select"
                value={editUnitSelect}
                onChange={(e) => setEditUnitSelect(e.target.value)}
                className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3 py-2 text-body-md text-light-on-surface"
              >
                {UNIT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {isEn ? opt.labelEn : opt.labelTh}
                  </option>
                ))}
                <option value="__custom__">{t.itemUnitCustomOpt}</option>
              </select>
              {editUnitSelect === "__custom__" && (
                <input
                  type="text"
                  required
                  value={editCustomUnit}
                  onChange={(e) => setEditCustomUnit(e.target.value)}
                  placeholder={t.itemUnitPh}
                  className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3 py-2 text-body-md text-light-on-surface"
                />
              )}
            </div>

            <label className="flex flex-col gap-1">
              <span className="font-label text-label-sm text-light-on-surface">
                {t.itemDescLabel}
              </span>
              <input
                type="text"
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
                className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3 py-2 text-body-md text-light-on-surface"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-label text-label-sm text-light-on-surface">
                {t.itemMinLabel}
              </span>
              <input
                type="number"
                min={1}
                step={1}
                required
                value={editMinQty}
                onChange={(e) => setEditMinQty(e.target.value)}
                className="w-full rounded-lg border border-light-outline bg-light-surface-container-lowest px-3 py-2 font-mono text-mono-md text-light-on-surface"
              />
            </label>

            <div className="flex flex-col gap-1.5">
              <span className="font-label text-label-sm text-light-on-surface">
                {isEn ? "Replace Photo (Optional)" : "เปลี่ยนรูปภาพ (ไม่บังคับ)"}
              </span>
              <div className="p-2.5 rounded-lg border border-light-outline-variant bg-light-surface-container-low flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <ProductThumb
                    src={editPreviewUrl ?? editingItem.image_data_url}
                    alt={editName || editingItem.name}
                    sizeClass="w-12 h-12"
                  />
                  <div className="text-body-sm text-light-on-surface-variant break-all">
                    {editPreviewUrl
                      ? editImageMeta
                      : editingItem.image_data_url
                        ? isEn
                          ? "Current photo"
                          : "รูปภาพปัจจุบัน"
                        : isEn
                          ? "No photo"
                          : "ยังไม่มีรูปภาพ"}
                  </div>
                </div>
                {editPreviewUrl && (
                  <button
                    type="button"
                    onClick={clearEditPhoto}
                    className="shrink-0 px-2.5 py-1 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest hover:bg-light-error-container text-light-error font-label text-label-sm"
                  >
                    {isEn ? "Clear" : "ล้างรูป"}
                  </button>
                )}
              </div>
              <input
                ref={editFileInputRef}
                type="file"
                accept=".jpg,.jpeg,.png,.webp,.bmp,.gif,image/*"
                onChange={(e) =>
                  readImageFile(e, (bytes, url, meta) => {
                    setEditImageBytes(bytes);
                    setEditPreviewUrl(url);
                    setEditImageMeta(meta);
                  })
                }
                className="w-full text-body-sm text-light-on-surface-variant file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-light-outline-variant file:bg-light-surface-container-low file:text-light-on-surface file:font-label file:text-label-sm"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => setEditingItem(null)}
                className="px-4 py-2 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest hover:bg-light-surface-container-low font-label text-label-sm text-light-on-surface transition-colors duration-state-change"
              >
                {isEn ? "Cancel" : "ยกเลิก"}
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="px-4 py-2 rounded-lg bg-light-primary text-light-on-primary hover:bg-light-primary-container font-label text-label-sm transition-all duration-state-change active:scale-[0.98] disabled:opacity-50"
              >
                {savingEdit ? (isEn ? "Saving..." : "กำลังบันทึก...") : isEn ? "Save Changes" : "บันทึกการแก้ไข"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        open={Boolean(deletingTarget)}
        lang={lang}
        tone="danger"
        busy={deletingBusy}
        title={isEn ? "Confirm Item Deletion" : "ยืนยันการลบของใช้"}
        message={
          deletingTarget
            ? isEn
              ? `Remove "${deletingTarget.name}" (${deletingTarget.item_code}) from active items?\n(This action will be recorded in the activity log)`
              : `ต้องการลบ "${deletingTarget.name}" (${deletingTarget.item_code}) ออกจากรายการหรือไม่?\n(การลบจะถูกบันทึกในประวัติและคืนโควตา)`
            : ""
        }
        confirmText={isEn ? "Delete Item" : "ลบของใช้"}
        onConfirm={confirmDelete}
        onCancel={() => setDeletingTarget(null)}
      />
    </section>
  );
}
