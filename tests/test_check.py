import struct
import unittest

from tests import helpers  # noqa: F401
import check


def answer(tid, rcode, ips):
    header = struct.pack(">HHHHHH", tid, 0x8180 | rcode, 1, len(ips), 0, 0)
    question = b"\x07example\x03com\x00" + struct.pack(">HH", 1, 1)
    records = b"".join(b"\xc0\x0c" + struct.pack(">HHIH", 1, 1, 60, 4) + bytes(int(p) for p in ip.split("."))
                       for ip in ips)
    return header + question + records


class Parsing(unittest.TestCase):
    def test_query_shape(self):
        tid, msg = check.build_query("example.com", 1)
        self.assertEqual(struct.unpack(">H", msg[:2])[0], tid)
        self.assertTrue(msg.endswith(b"\x07example\x03com\x00\x00\x01\x00\x01"))

    def test_blocked_and_normal_answers(self):
        rcode, addrs = check.parse_answer(answer(7, 0, ["0.0.0.0"]))
        self.assertTrue(check.looks_blocked(rcode, addrs))
        rcode, addrs = check.parse_answer(answer(7, 0, ["93.184.215.14"]))
        self.assertFalse(check.looks_blocked(rcode, addrs))
        rcode, addrs = check.parse_answer(answer(7, 3, []))
        self.assertTrue(check.looks_blocked(rcode, addrs))


if __name__ == "__main__":
    unittest.main()
