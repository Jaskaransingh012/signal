class InMemoryTestOTPProvider:
    def __init__(self):
        self.codes: dict[str, str] = {}

    def accepts(self, identifier: str) -> bool:
        return True

    def send(self, identifier: str, code: str) -> None:
        self.codes[identifier] = code
