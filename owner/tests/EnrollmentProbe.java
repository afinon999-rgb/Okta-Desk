// Read only. Exercise the same metadata queries as step 03 before any key is opened.
class EnrollmentProbe {
    public static void main(String[] args) throws Exception {
        var target = ConnectSigner.selectTarget(null, args);
        if (!target.repo().equals("Okta-Desk/Okta-Desk-Android-Signer") || !target.revision().equals(args[0])
                || !target.expectedCertificate().equals(args[1])) {
            throw new IllegalStateException("Unexpected reviewed signing target");
        }
        var status = ConnectSigner.inspect(target.repo(), target.revision());
        if (!status.pin().equals(args[1]) || status.fields().size() != 2) {
            throw new IllegalStateException("Unexpected fixture signing metadata");
        }
        System.out.println("OKTA_WINDOWS_ENROLLMENT_PREFLIGHT_OK");
    }
}
