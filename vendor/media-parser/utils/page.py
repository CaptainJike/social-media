"""Read a public HTML document once. Never resolve external resources."""

def document(source):
    from lxml import etree
    parser = etree.HTMLParser(encoding="utf-8", no_network=True)
    root = etree.HTML((source or "").encode("utf-8", "replace"), parser)
    return root if root is not None else etree.Element("html")


def attr(node, name, default=None):
    return node.get(name, default) if node is not None else default


def meta(root, name, fallback=None):
    tag = root.find(f".//meta[@property='{name}']")
    if tag is None and fallback:
        tag = root.find(f".//meta[@name='{fallback}']")
    return attr(tag, "content")


def first(root, *classes, tag="*", within=None):
    if root is not None:
        for node in root.iterdescendants(tag):
            if classes and not any(name in node.get("class", "").split() for name in classes):
                continue
            if not within or any(within in el.get("class", "").split() for el in node.iterancestors()):
                return node


def text(node, sep=""):
    if node is None:
        return ""
    values = node.xpath(".//text()[not(ancestor::script or ancestor::style or ancestor::template)]")
    return sep.join(value.strip() for value in values if value.strip())
