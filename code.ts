// Contrast Checker by Figma

// Show the HTML page in "ui.html" with Figma theme support enabled.
figma.showUI(__html__, { width: 400, height: 600, themeColors: true });

// Listen for selection changes on the canvas
figma.on('selectionchange', () => {
  sendSelectionToUI();
});

// Initial check on load
sendSelectionToUI();

// Handle messages sent from the UI
figma.ui.onmessage = async (msg) => {
  if (msg.type === 'select-node') {
    const node = await figma.getNodeByIdAsync(msg.id);
    if (node && node.type !== 'DOCUMENT' && node.type !== 'PAGE') {
      figma.currentPage.selection = [node as SceneNode];
      figma.viewport.scrollAndZoomIntoView([node as SceneNode]);
    }
  }

  if (msg.type === 'update-color') {
    const node = await figma.getNodeByIdAsync(msg.id);
    if (node && node.type === 'TEXT') {
      const textNode = node as TextNode;
      try {
        // Load fonts for all characters first to avoid errors when modifying text properties
        await Promise.all(
          textNode.getRangeAllFontNames(0, textNode.characters.length)
            .map(figma.loadFontAsync)
        );
        textNode.fills = [{ type: 'SOLID', color: msg.color }];
        // Re-analyze selection to update UI state
        sendSelectionToUI();
      } catch (err) {
        console.error('Failed to update text color', err);
      }
    }
  }
};

interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

function getPrimarySolidColor(node: SceneNode): RGB | null {
  if ('fills' in node && Array.isArray(node.fills)) {
    const solidFill = node.fills.find(f => f.type === 'SOLID' && f.visible !== false);
    if (solidFill) {
      return (solidFill as SolidPaint).color;
    }
  }
  return null;
}

function isFontBold(textNode: TextNode): boolean {
  const font = textNode.fontName;
  if (font === figma.mixed) {
    const rangeFont = textNode.getRangeFontName(0, 1);
    if (typeof rangeFont === 'object' && rangeFont !== null && 'style' in rangeFont) {
      const style = rangeFont.style.toLowerCase();
      return style.includes('bold') || style.includes('medium') || style.includes('semibold') || style.includes('black');
    }
    return false;
  } else if (font && typeof font === 'object' && 'style' in font) {
    const style = font.style.toLowerCase();
    return style.includes('bold') || style.includes('medium') || style.includes('semibold') || style.includes('black');
  }
  return false;
}

function getFontSize(textNode: TextNode): number {
  const size = textNode.fontSize;
  if (size === figma.mixed) {
    const rangeSize = textNode.getRangeFontSize(0, 1);
    return typeof rangeSize === 'number' ? rangeSize : 16;
  }
  return typeof size === 'number' ? size : 16;
}

function isLargeText(size: number, isBold: boolean): boolean {
  if (isBold) {
    return size >= 18.67; // 14pt bold
  }
  return size >= 24; // 18pt regular
}

function getLuminance(color: RGB): number {
  const r = color.r;
  const g = color.g;
  const b = color.b;
  
  const R = r <= 0.03928 ? r / 12.92 : Math.pow((r + 0.055) / 1.055, 2.4);
  const G = g <= 0.03928 ? g / 12.92 : Math.pow((g + 0.055) / 1.055, 2.4);
  const B = b <= 0.03928 ? b / 12.92 : Math.pow((b + 0.055) / 1.055, 2.4);
  
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

function calculateContrastRatio(fg: RGB, bg: RGB): number {
  const l1 = getLuminance(fg);
  const l2 = getLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function passesContrast(ratio: number, isLarge: boolean, level: 'AA' | 'AAA'): boolean {
  if (level === 'AA') {
    return isLarge ? ratio >= 3.0 : ratio >= 4.5;
  } else {
    return isLarge ? ratio >= 4.5 : ratio >= 7.0;
  }
}

function intersects(box1: BoundingBox, box2: BoundingBox): boolean {
  return (
    box1.x < box2.x + box2.width &&
    box1.x + box1.width > box2.x &&
    box1.y < box2.y + box2.height &&
    box1.y + box1.height > box2.y
  );
}

function findBackgroundForTextNode(textNode: TextNode): RGB {
  const defaultColor: RGB = { r: 1, g: 1, b: 1 }; // Default to White
  const box1 = textNode.absoluteBoundingBox;
  if (!box1) return defaultColor;

  // 1. Search sibling layers behind the text node in the same parent container
  const parent = textNode.parent;
  if (parent) {
    const index = parent.children.indexOf(textNode);
    if (index > 0) {
      for (let i = index - 1; i >= 0; i--) {
        const sibling = parent.children[i];
        const box2 = sibling.absoluteBoundingBox;
        if (box2 && intersects(box1, box2)) {
          const color = getPrimarySolidColor(sibling);
          if (color) return color;
        }
      }
    }
  }

  // 2. Walk up parent hierarchy and find the first ancestor with a solid fill
  let ancestor = textNode.parent;
  while (ancestor && ancestor.type !== 'DOCUMENT' && ancestor.type !== 'PAGE') {
    if ('fills' in ancestor && Array.isArray(ancestor.fills)) {
      const color = getPrimarySolidColor(ancestor as SceneNode);
      if (color) return color;
    }
    
    // Also check if this ancestor has siblings behind it that overlap our text node
    const grandParent = ancestor.parent;
    if (grandParent) {
      const idx = grandParent.children.indexOf(ancestor as SceneNode);
      if (idx > 0) {
        for (let i = idx - 1; i >= 0; i--) {
          const sibling = grandParent.children[i];
          const box2 = sibling.absoluteBoundingBox;
          if (box2 && intersects(box1, box2)) {
            const color = getPrimarySolidColor(sibling);
            if (color) return color;
          }
        }
      }
    }
    
    ancestor = ancestor.parent;
  }

  // 3. Fallback to page background
  if (figma.currentPage && figma.currentPage.backgrounds) {
    const pageBg = figma.currentPage.backgrounds.find(bg => bg.type === 'SOLID' && bg.visible !== false);
    if (pageBg) return (pageBg as SolidPaint).color;
  }

  return defaultColor;
}

function sendSelectionToUI() {
  const selection = figma.currentPage.selection;
  if (selection.length === 0) {
    figma.ui.postMessage({ type: 'empty-selection' });
    return;
  }

  // Case 1: Two elements selected (comparison mode)
  if (selection.length === 2) {
    const color1 = getPrimarySolidColor(selection[0]);
    const color2 = getPrimarySolidColor(selection[1]);

    if (color1 && color2) {
      const isFirstText = selection[0].type === 'TEXT';
      const isSecondText = selection[1].type === 'TEXT';
      
      let fgColor = color1;
      let bgColor = color2;
      let textNode: TextNode | null = null;

      if (isSecondText && !isFirstText) {
        fgColor = color2;
        bgColor = color1;
        textNode = selection[1] as TextNode;
      } else if (isFirstText) {
        textNode = selection[0] as TextNode;
      }

      const ratio = calculateContrastRatio(fgColor, bgColor);
      const isBold = textNode ? isFontBold(textNode) : false;
      const fontSize = textNode ? getFontSize(textNode) : 16;
      const isLarge = isLargeText(fontSize, isBold);

      figma.ui.postMessage({
        type: 'single-contrast',
        textName: textNode ? textNode.name : `${selection[0].name} vs ${selection[1].name}`,
        textContent: textNode ? textNode.characters.slice(0, 100) : 'Visual Comparison',
        fgColor,
        bgColor,
        contrastRatio: ratio,
        nodeId: textNode ? textNode.id : null, // only allow updating if text is present
        isLarge,
        isText: !!textNode
      });
      return;
    }
  }

  // Case 2: Bulk selection or a Frame/Group is selected
  let textNodes: TextNode[] = [];
  
  if (selection.length === 1 && (selection[0].type === 'FRAME' || selection[0].type === 'GROUP' || selection[0].type === 'SECTION' || selection[0].type === 'COMPONENT' || selection[0].type === 'INSTANCE')) {
    const container = selection[0] as FrameNode | GroupNode | ComponentNode | InstanceNode | SectionNode;
    textNodes = container.findAll(node => node.type === 'TEXT') as TextNode[];
  } else {
    textNodes = selection.filter(node => node.type === 'TEXT') as TextNode[];
    for (const node of selection) {
      if (node.type === 'FRAME' || node.type === 'GROUP' || node.type === 'SECTION' || node.type === 'COMPONENT' || node.type === 'INSTANCE') {
        const container = node as FrameNode | GroupNode | ComponentNode | InstanceNode | SectionNode;
        const innerTexts = container.findAll(n => n.type === 'TEXT') as TextNode[];
        textNodes.push(...innerTexts);
      }
    }
    textNodes = Array.from(new Set(textNodes));
  }

  // Single text node selected (or found)
  if (textNodes.length === 1) {
    const textNode = textNodes[0];
    const fgColor = getPrimarySolidColor(textNode);
    if (fgColor) {
      const bgColor = findBackgroundForTextNode(textNode);
      const ratio = calculateContrastRatio(fgColor, bgColor);
      const isBold = isFontBold(textNode);
      const fontSize = getFontSize(textNode);
      const isLarge = isLargeText(fontSize, isBold);

      figma.ui.postMessage({
        type: 'single-contrast',
        textName: textNode.name,
        textContent: textNode.characters.slice(0, 100),
        fgColor,
        bgColor,
        contrastRatio: ratio,
        nodeId: textNode.id,
        isLarge,
        isText: true
      });
      return;
    }
  }

  // Multiple text nodes selected (bulk check mode)
  if (textNodes.length > 1) {
    const list: {
      id: string;
      name: string;
      text: string;
      fgColor: RGB;
      bgColor: RGB;
      contrastRatio: number;
      isLarge: boolean;
      passesAA: boolean;
      passesAAA: boolean;
    }[] = [];
    for (const textNode of textNodes) {
      const fgColor = getPrimarySolidColor(textNode);
      if (!fgColor) continue;
      const bgColor = findBackgroundForTextNode(textNode);
      const ratio = calculateContrastRatio(fgColor, bgColor);
      const isBold = isFontBold(textNode);
      const fontSize = getFontSize(textNode);
      const isLarge = isLargeText(fontSize, isBold);
      
      list.push({
        id: textNode.id,
        name: textNode.name,
        text: textNode.characters.slice(0, 40),
        fgColor,
        bgColor,
        contrastRatio: ratio,
        isLarge,
        passesAA: passesContrast(ratio, isLarge, 'AA'),
        passesAAA: passesContrast(ratio, isLarge, 'AAA')
      });
    }

    figma.ui.postMessage({
      type: 'bulk-contrast',
      elements: list,
      containerName: selection.length === 1 ? selection[0].name : `${selection.length} Selected Elements`
    });
    return;
  }

  // Fallback: single element with color but not text
  if (selection.length === 1) {
    const color = getPrimarySolidColor(selection[0]);
    if (color) {
      const ratioWhite = calculateContrastRatio(color, { r: 1, g: 1, b: 1 });
      const ratioBlack = calculateContrastRatio(color, { r: 0, g: 0, b: 0 });
      
      figma.ui.postMessage({
        type: 'single-color',
        name: selection[0].name,
        color,
        ratioWhite,
        ratioBlack
      });
      return;
    }
  }

  figma.ui.postMessage({ type: 'empty-selection' });
}
