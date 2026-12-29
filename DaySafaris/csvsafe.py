def safe_cell(value):
    """Spreadsheet formula injection: a text cell starting with = + - @ (or a tab/CR) would run as a formula in Excel."""
    if isinstance(value, str) and value[:1] in ('=', '+', '-', '@', '\t', '\r'):
        return "'" + value
    return value


def safe_row(row):
    return [safe_cell(v) for v in row]
