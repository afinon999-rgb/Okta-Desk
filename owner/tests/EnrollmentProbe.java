// Read only. Exercise the same metadata queries as step 03 before any key is opened.
class EnrollmentProbe {
    public static void main(String[] args) throws Exception {
        var status = ConnectSigner.inspect("Okta-Desk/Okta-Desk-Android-Signer", args[0]);
        if (!status.pin().equals(args[1]) || status.fields().size() != 2) {
            throw new IllegalStateException("Unexpected fixture signing metadata");
        }
        System.out.println("OKTA_WINDOWS_ENROLLMENT_PREFLIGHT_OK");
    }
}
