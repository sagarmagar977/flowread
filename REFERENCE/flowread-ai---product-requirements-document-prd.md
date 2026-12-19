# Product Requirements Document (PRD): FlowRead AI

**Product Name:** FlowRead AI (Mobile PDF Reflow Reader)\
**Platform:** Android (Mobile-First PWA / Native Android Blueprint)\
**Status:** Prototype Complete (`index.html`)

---

## 1. Problem Statement

Reading fixed-layout PDF books on portrait smartphone screens is frustrating. Traditional PDF readers shrink entire physical pages to fit the phone width, resulting in tiny, unreadable text. Users are forced to either pinch-and-zoom constantly or hold their phone awkwardly in landscape mode.

In contrast, reading long responses inside modern AI apps (like **Gemini** or **ChatGPT**) or **EPUB** readers is effortless in portrait mode—the text is large, crisp, high-contrast, and scrolls continuously down without cramped page margins.

## 2. Product Vision & Goal

Build a mobile-first PDF reader that takes any PDF book, textbook, or technical manual, strips away rigid print-page constraints, and **reflows the content into a clean, continuous, vertically scrollable portrait stream**—while intelligently preserving:

* True reading order across multi-column pages (**Left Column → Right Column**)
* Distinct page zones (**Header → Body Columns → Footer**)
* Original PDF text colors (headings, links, warnings, callouts)
* Embedded images, diagrams, and interactive user-cropped tables

---

## 3. Core Features & Functional Requirements

### 3.1 Continuous Portrait Reflow (AI / EPUB Reading Stream)

* **Single-Column Mobile Flow:** Wrapped PDF lines are merged into smooth, continuous paragraphs that wrap naturally to the phone's portrait width.
* **Seamless Page Transitions:** Pages flow directly into one another vertically rather than trapping the user inside a fixed page box.
* **Subtle Page Break Dividers:** A minimal dashed divider (`PAGE 2`, `PAGE 3`, etc.) marks where each original page begins without breaking reading flow.
* **Quick-Jump & Progress Tracking:** A top reading progress bar and a floating bottom pill showing `Page X of Y`, with a **Jump to Page** modal and **Back to Top** button.

### 3.2 Intelligent 3-Zone Spatial Layout Engine

To prevent text jumbling on complex books (e.g., O'Reilly technical books), the parser analyzes raw `(x, y)` coordinates and vector rules **before** merging lines:

1. **Header Zone:** Detects top full-width titles, banners, and logos (`y` near top margin or noticeably larger font height) and renders them first.
2. **Body Zone (Multi-Column Support):**
   * Scans vertically down the page for a clean column gutter (anywhere between `38%` and `66%` width to support both symmetrical 50/50 and asymmetrical 55/45 layouts).
   * Splits raw PDF items into **Left Column** and **Right Column** first.
   * Processes the entire **Left Column top-to-bottom**, followed by the entire **Right Column top-to-bottom**.
3. **Footer Zone:**
   * Detects footers using both horizontal vector divider lines (e.g., red/gray rules) and large vertical gaps in the lower `34%` of the page.
   * Applies the same column-splitting logic to the footer (**Left Footer → Right Footer**).
4. **Structured Content Recognition:**
   * **Table of Contents (TOC):** Detects lines with right-aligned page numbers and renders clean, indented rows with tabular numerals instead of mashing them into paragraphs.
   * **Bullet Lists:** Preserves bullets (`•`, `▪`, `●`, `■`) and joins wrapped continuation lines into the same list item.
   * **Inline Code:** Detects monospace fonts (`Courier`, `Consolas`, `Mono`) and wraps them in subtle code pills.

### 3.3 Original PDF Text Color Preservation

* Extracts text fill colors directly from PDF drawing operators (`RGB` and `CMYK`) and matches them to text runs by string content (preventing color drift/bleeding onto wrong headings).
* **Theme-Aware Contrast Adaptation:** Automatically boosts luminance of dark colored text (e.g., dark red links or dark blue callouts) in **Dark Mode** so they remain legible.
* **User Toggle:** Includes a toggle inside Reading Settings to turn **Preserve PDF Text Colors** on or off at any time.

### 3.4 Image Extraction & Interactive Table/Diagram Cropper

* **Automatic Image Extraction:** Extracts embedded bitmap images and illustrations (`paintImageXObject`) safely without blocking page loading.
* **Interactive Crop Tool (`Crop Table/Img`):** Every page divider includes a button to open the original rendered PDF page in a touch/mouse canvas viewer. Users can drag a selection box over any complex **table, formula, chart, or diagram** and drop it straight into their portrait reading stream.
* **Fullscreen Zoom Lightbox:** Tapping any extracted or cropped image opens a high-resolution zoom viewer.

### 3.5 Reading Comfort & Customization (`Aa` Drawer)

* **Themes:** Light, Sepia, and Dark (default).
* **Font Size:** Slider and `A-` / `A+` buttons (`14px` to `28px`).
* **Font Families:** Switch between **Modern AI (Inter)** and **Book Serif (Literata)**.

---

## 4. Non-Functional Requirements & Performance

* **100% Client-Side & Private:** PDFs are parsed locally on the device (`PDF.js`); no book files are uploaded to external servers.
* **Instant First-Page Rendering:** Reflows and displays the first batch of pages immediately while remaining pages stream smoothly in the background without freezing the UI.
* **No Deadlocks:** Safe checks (`page.objs.has()`) prevent hanging on shared or unrendered image resources.